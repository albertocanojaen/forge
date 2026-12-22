#!/usr/bin/env node
// Creates the labels, milestones, issues and project board from planning/BACKLOG.md.
// Usage: node scripts/plan.mjs --repo OWNER/REPO [--title "Forge MVP"] [--dry-run] [--no-project]
// Safe to run again: it skips what exists and never edits or deletes an issue.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROJECT_TITLE, ensureStatuses, fail, findProject, gh, ghJson, readFields, readItems, setField } from "./github.mjs";

const MILESTONES = {
  M0: ["M0 Foundations", "Build, test and lint with one command."],
  M1: ["M1 First PR", "Label an issue and get a draft PR."],
  M2: ["M2 Proof of done", "Each criterion with its test and screenshot. Ends with Gate A."],
  M3: ["M3 Version 0.1", "AI review, fix loop and one-command install. Ends with Gate B."],
  Later: ["Later", "Waits until someone asks for it."],
};
const PRIORITIES = ["P0", "P1", "P2"];
const SIZES = ["S", "M", "L"];
const LABELS = {
  agent: ["1D76DB", "Can be done by Claude Code or Codex"],
  human: ["D4A72C", "Needs a person"],
  security: ["B60205", "Ask the other agent to review it"],
  "forge:ready": ["0E8A16", "Starts a Forge run on this issue"],
  "forge:blocked": ["E11D21", "Forge stopped; the comment says why"],
};

function parseArgs(argv) {
  const options = { title: PROJECT_TITLE, dryRun: false, project: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--no-project") options.project = false;
    else if (arg === "--repo" || arg === "--title") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) fail(`${arg} needs a value.`);
      options[arg.slice(2)] = value;
    } else fail(`Unknown option ${arg}.`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo ?? "")) fail("Add --repo OWNER/REPO.");
  return options;
}

export function parseBacklog(text) {
  const sections = text.replace(/\r\n/g, "\n").split(/^## /m).slice(1);
  const seen = new Set();
  return sections.map((section) => {
    const [heading, meta, ...rest] = section.split("\n");
    const head = heading.match(/^([a-z][a-z0-9-]*): (.+)$/);
    if (!head) throw new Error(`Bad title "## ${heading}". Use "## key: Title".`);
    const [, key, title] = head;
    const parts = meta.split("|").map((part) => part.trim());
    const [milestone, priority, size, who, needsText = ""] = parts;
    const labels = (who ?? "").split(",").map((label) => label.trim());
    const needs = needsText.replace(/^needs:\s*/, "").split(",").map((need) => need.trim()).filter((need) => need && need !== "none");
    const problem =
      parts.length !== 5 || !needsText.startsWith("needs:") ? "the line under the title needs 5 parts"
      : seen.has(key) ? "the key is used twice"
      : !MILESTONES[milestone] ? `unknown milestone ${milestone}`
      : !PRIORITIES.includes(priority) ? `unknown priority ${priority}`
      : !SIZES.includes(size) ? `unknown size ${size}`
      : labels.find((label) => !LABELS[label]) ? `unknown label in "${who}"`
      : needs.find((need) => !seen.has(need)) ? `"${needs.find((need) => !seen.has(need))}" must come earlier in the file`
      : null;
    if (problem) throw new Error(`Issue "${key}": ${problem}.`);
    seen.add(key);
    return { key, title, milestone, priority, size, labels, needs, body: rest.join("\n").trim().replace(/^### /gm, "## ") };
  });
}

const marker = (key) => `<!-- forge-plan:${key} -->`;

export function renderBody(item, numbers) {
  const blockedBy = item.needs.length ? `\n\n## Blocked by\n\n${item.needs.map((need) => `- #${numbers.get(need)}`).join("\n")}` : "";
  return `${item.body}${blockedBy}\n\n${marker(item.key)}\n`;
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function printPlan(items) {
  for (const [id, [name]] of Object.entries(MILESTONES)) {
    const group = items.filter((item) => item.milestone === id);
    console.log(`\n${name} (${group.length})`);
    for (const item of group) console.log(`  ${item.priority} ${item.size}  ${item.title}  [${item.labels.join(", ")}]${item.needs.length ? `  after: ${item.needs.join(", ")}` : ""}`);
  }
  console.log(`\n${items.length} issues in total.`);
}

function createIssues(items, repo) {
  for (const [name, [color, description]] of Object.entries(LABELS)) gh(["label", "create", name, "--repo", repo, "--color", color, "--description", description, "--force"]);
  const existing = ghJson(["api", `repos/${repo}/milestones?state=all&per_page=100`]).map((entry) => entry.title);
  for (const [name, description] of Object.values(MILESTONES)) {
    if (!existing.includes(name)) gh(["api", `repos/${repo}/milestones`, "-f", `title=${name}`, "-f", `description=${description}`]);
  }
  const numbers = new Map();
  const urls = new Map();
  for (const issue of ghJson(["issue", "list", "--repo", repo, "--state", "all", "--limit", "1000", "--json", "number,url,body"])) {
    const key = issue.body.match(/<!-- forge-plan:([a-z0-9-]+) -->/)?.[1];
    if (key) { numbers.set(key, issue.number); urls.set(key, issue.url); }
  }
  for (const item of items) {
    if (numbers.has(item.key)) { console.log(`exists   #${numbers.get(item.key)} ${item.title}`); continue; }
    const args = ["issue", "create", "--repo", repo, "--title", item.title, "--milestone", MILESTONES[item.milestone][0], "--body-file", "-"];
    for (const label of item.labels) args.push("--label", label);
    const url = gh(args, renderBody(item, numbers)).split("\n").pop();
    numbers.set(item.key, Number(url.split("/").pop()));
    urls.set(item.key, url);
    console.log(`created  #${numbers.get(item.key)} ${item.title}`);
    pause(Number(process.env.FORGE_PLAN_PAUSE_MS ?? 1000)); // GitHub limits fast bursts of new content
  }
  return urls;
}

function fillProject(items, urls, { repo, title }) {
  const [owner, name] = repo.split("/");
  const found = findProject(owner, title);
  const project = found ?? ghJson(["project", "create", "--owner", owner, "--title", title, "--format", "json"]);
  const number = String(project.number);
  if (!found) gh(["project", "link", number, "--owner", owner, "--repo", name]);
  ensureStatuses(project.id);
  const names = readFields(owner, number).map((field) => field.name);
  for (const [field, options] of [["Priority", PRIORITIES], ["Size", SIZES]]) {
    if (!names.includes(field)) gh(["project", "field-create", number, "--owner", owner, "--name", field, "--data-type", "SINGLE_SELECT", "--single-select-options", options.join(",")]);
  }
  const fields = readFields(owner, number);
  const present = new Map(readItems(owner, number).map((entry) => [entry.content?.url, entry]));
  for (const item of items) {
    const url = urls.get(item.key);
    const onBoard = present.get(url);
    if (onBoard?.priority && onBoard.status) continue; // keep changes that people made on the board
    const { id } = onBoard ?? ghJson(["project", "item-add", number, "--owner", owner, "--url", url, "--format", "json"]);
    if (!onBoard?.status) setField(project, fields, id, "Status", "Todo");
    setField(project, fields, id, "Size", item.size);
    setField(project, fields, id, "Priority", item.priority);
    console.log(`on board ${item.title}`);
  }
  return project.url;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const options = parseArgs(process.argv.slice(2));
  let items;
  try {
    items = parseBacklog(readFileSync(new URL("../planning/BACKLOG.md", import.meta.url), "utf8"));
  } catch (error) {
    fail(error.message);
  }
  if (options.dryRun) {
    printPlan(items);
    console.log("Dry run: nothing was created.");
  } else {
    const urls = createIssues(items, options.repo);
    const board = options.project ? fillProject(items, urls, options) : null;
    console.log(`\nDone. Issues: https://github.com/${options.repo}/issues${board ? `\nBoard:  ${board}` : ""}`);
  }
}
