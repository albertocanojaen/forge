#!/usr/bin/env node
// Finds the next task and moves tasks on the project board.
//   node scripts/board.mjs next [--through M3] [--track execution]     what to do now, in all milestones and tracks unless you say otherwise
//   node scripts/board.mjs move 12 "In Review"     move issue 12 to another column
//   node scripts/board.mjs status                  progress per milestone
import { PROJECT_TITLE, STATUSES, fail, findProject, gh, ghJson, readFields, readItems, setField } from "./github.mjs";

const repo = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
const owner = repo.split("/")[0];
const project = findProject(owner, PROJECT_TITLE);
if (!project) fail(`There is no project "${PROJECT_TITLE}". Run: node scripts/plan.mjs --repo ${repo}`);

function readTasks() {
  const items = new Map(readItems(owner, project.number).map((item) => [item.content?.url, item]));
  return ghJson(["issue", "list", "--repo", repo, "--state", "all", "--limit", "1000", "--json", "number,title,url,state,labels,milestone,body"])
    .filter((issue) => items.has(issue.url))
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      url: issue.url,
      closed: issue.state === "CLOSED",
      labels: issue.labels.map((label) => label.name),
      milestone: issue.milestone?.title ?? "",
      itemId: items.get(issue.url).id,
      status: items.get(issue.url).status ?? "Todo",
      blockedBy: [...(issue.body.split(/^## Blocked by$/m)[1] ?? "").matchAll(/^- #(\d+)/gm)].map((match) => Number(match[1])),
    }))
    .sort((a, b) => a.milestone.localeCompare(b.milestone) || a.number - b.number);
}

const line = (task) => `#${task.number} ${task.title} | ${task.milestone} | ${task.labels.join(", ")}`;

function next({ through = "M9", track }) {
  const tasks = readTasks();
  const closed = new Set(tasks.filter((task) => task.closed).map((task) => task.number));
  const open = tasks.filter((task) => !task.closed && /^M\d/.test(task.milestone) && task.milestone.slice(0, 2) <= through && (!track || task.labels.includes(`track:${track}`)));
  const forPeople = open.filter((task) => task.status === "Blocked" || (task.labels.includes("human") && task.blockedBy.every((number) => closed.has(number))));
  const active = open.filter((task) => ["In Progress", "In Review"].includes(task.status) && !forPeople.includes(task));
  const ready = open.filter((task) => task.status === "Todo" && task.labels.includes("agent") && task.blockedBy.every((number) => closed.has(number)));
  for (const task of active) console.log(`CONTINUE (${task.status}) ${line(task)}`);
  if (!active.length && ready.length) console.log(`NEXT ${line(ready[0])}`);
  for (const task of forPeople) console.log(`WAITS FOR A PERSON ${line(task)}`);
  if (!open.length) console.log(`FINISHED: every issue up to ${through} is closed.`);
  else if (!active.length && !ready.length) console.log("NOTHING FOR AN AGENT: the open issues wait for a person or for each other.");
}

function move(number, status) {
  if (!STATUSES.some(([name]) => name === status)) fail(`Unknown column "${status}". Use one of: ${STATUSES.map(([name]) => name).join(", ")}.`);
  const task = readTasks().find((entry) => entry.number === Number(number));
  if (!task) fail(`Issue #${number} is not on the board.`);
  if (status === "Done" && !task.closed) fail(`Issue #${number} is still open. Merge its PR first; that closes it.`);
  setField(project, readFields(owner, project.number), task.itemId, "Status", status);
  console.log(`#${number}: ${task.status} -> ${status}`);
}

function status() {
  const tasks = readTasks();
  for (const milestone of new Set(tasks.map((task) => task.milestone))) {
    const group = tasks.filter((task) => task.milestone === milestone);
    const counts = STATUSES.map(([name]) => [name, group.filter((task) => task.status === name).length]).filter(([, count]) => count);
    console.log(`${milestone || "No milestone"}: ${group.filter((task) => task.closed).length} of ${group.length} closed (${counts.map(([name, count]) => `${name} ${count}`).join(", ")})`);
  }
}

const [command, ...args] = process.argv.slice(2);
const OPTIONS = { "--through": /^M\d$/, "--track": /^(execution|intelligence)$/ };
const isOption = (_, i) => i % 2 === 1 || OPTIONS[args[i]]?.test(args[i + 1] ?? "");
if (command === "next" && args.every(isOption)) next(Object.fromEntries(args.flatMap((arg, i) => (i % 2 ? [] : [[arg.slice(2), args[i + 1]]]))));
else if (command === "move" && args.length === 2) move(args[0].replace("#", ""), args[1]);
else if (command === "status" && !args.length) status();
else fail('Use: next [--through M3] [--track execution|intelligence] | move NUMBER "COLUMN" | status');
