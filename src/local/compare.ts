import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse, parseDocument } from "yaml";
import { z } from "zod";
import { takeSnapshot } from "../agent/snapshot.js";
import { buildBrief, isSource } from "../core/brief.js";
import { type Config, ConfigError, parseConfig } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import type { RunRecord } from "../core/run-record.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "../core/work-item.js";
import { openJournal } from "./journal.js";
import { type PreviewOptions, preview } from "./preview.js";
import { proveCandidate } from "./proof.js";
import { requireEnvironment } from "./readiness.js";
import { workspaceOf } from "./workspace.js";

const planSchema = z.strictObject({
  /** How often each story runs on each side. */
  times: z.int().min(1).max(20).default(3),
  /** Instead of `agent` in `forge.yml`, on both sides. */
  agent: z.record(z.string(), z.unknown()).optional(),
  stories: z
    .array(
      z.strictObject({
        commit: z.string().regex(/^[0-9a-f]{7,64}$/),
        /** A file with "# Title" in the first line, and then the text of the issue. */
        file: z.string().min(1),
        /** Files that a person knows the story needs. */
        needs: z.array(z.string()).default([]),
      }),
    )
    .min(1)
    .max(30),
});

const SIDES = ["with", "without"] as const;
type Side = (typeof SIDES)[number];
type Story = {
  title: string;
  /** The same files on both sides, except for `brief` in `forge.yml`. */
  items: Record<Side, WorkItem>;
  config: Config;
  /** Needed files that the brief does not name. */
  missed: string[];
};
export type Comparison = { times: number; stories: Story[]; source: string; root: string };
type Result = { story: Story; side: Side; record: RunRecord };

/** Reads the stories and makes a commit for each side, in a copy of the repo inside `root`. */
export function prepareComparison(input: {
  file: string;
  folder: string;
  data: string;
}): Comparison {
  const { folder, data } = input;
  const file = resolve(folder, input.file);
  const plan = planSchema.safeParse(readPlan(file));
  if (!plan.success) {
    const [issue] = plan.error.issues;
    throw new ExplainedError(
      `${input.file} is not right. ${issue?.path.join(".")}: ${issue?.message}. Correct it and try again.`,
    );
  }
  mkdirSync(data, { recursive: true });
  const root = mkdtempSync(join(data, "compare-"));
  try {
    const source = join(root, "repo.git");
    // It has also the commits that no branch has any more.
    execFileSync("git", ["clone", "--quiet", "--bare", "--shared", folder, source], quiet);
    const agent = plan.data.agent && { agent: plan.data.agent };
    const stories = plan.data.stories.map((one, index) => {
      const text = readText(resolve(file, "..", one.file));
      const [first = "", ...rest] = text.split("\n");
      const story = {
        ...{ issue: index + 1, title: first.replace(/^#\s*/, ""), body: rest.join("\n") },
      };
      const base = commitOf(source, one.commit);
      const shas = SIDES.map((side) =>
        commitFor(source, base, `${index}-${side}`, { ...agent, brief: side === "with" }),
      );
      const [withBrief = "", without = ""] = shas;
      const items = {
        with: parseWorkItem({ ...story, baseSha: withBrief }),
        without: parseWorkItem({ ...story, baseSha: without }),
      };
      const snapshot = takeSnapshot(source, join(root, `files-${index}.git`), withBrief);
      const config = parseConfig(snapshot.readFile("forge.yml"));
      if (config.agent.runtime !== "claude-code") {
        throw new ExplainedError("A comparison needs `runtime: claude-code` in forge.yml.");
      }
      const brief = JSON.stringify(buildBrief(items.with, snapshot.readFiles(isSource)) ?? "");
      const missed = one.needs.filter((path) => !brief.includes(JSON.stringify(path)));
      return { title: items.with.title, items, config, missed };
    });
    for (const { items } of stories) requireEnvironment(data, source, items.with.baseSha);
    return { times: plan.data.times, stories, source, root };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    const isExplained = error instanceof ConfigError || error instanceof WorkItemError;
    throw isExplained ? new ExplainedError(error.message) : error;
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw new ExplainedError(`Forge cannot read ${file}. Check the name and try again.`);
  }
}

function readPlan(file: string): unknown {
  const text = readText(file);
  try {
    return parse(text);
  } catch {
    throw new ExplainedError(`${file} is not YAML. Correct it and try again.`);
  }
}

function commitOf(source: string, commit: string): string {
  try {
    return git(source, ["rev-parse", "--verify", `${commit}^{commit}`]).trim();
  } catch {
    throw new ExplainedError(`This repo has no commit ${commit}. Fetch it and try again.`);
  }
}

const quiet = { encoding: "utf8", stdio: "pipe" } as const;
const git = (source: string, args: string[], input = "", index = "") =>
  execFileSync(
    "git",
    ["-c", "user.name=Forge", "-c", "user.email=forge@localhost", `--git-dir=${source}`, ...args],
    { ...quiet, input, env: { ...process.env, ...(index && { GIT_INDEX_FILE: index }) } },
  );

/** The commit with these settings in `forge.yml`, and with nothing else changed. */
function commitFor(source: string, base: string, name: string, settings: object): string {
  const listed = git(source, ["ls-tree", "--name-only", base, "--", "forge.yml"]);
  const old = listed ? git(source, ["show", `${base}:forge.yml`]) : "";
  parseConfig(old);
  const config = parseDocument(old);
  for (const [key, value] of Object.entries(settings)) config.set(key, value);
  const index = join(source, `index-${name}`);
  git(source, ["read-tree", base], "", index);
  const blob = git(source, ["hash-object", "-w", "--stdin"], String(config)).trim();
  git(source, ["update-index", "--add", "--cacheinfo", `100644,${blob},forge.yml`], "", index);
  const tree = git(source, ["write-tree"], "", index).trim();
  const sha = git(source, ["commit-tree", tree, "-p", base, "-m", "Compare"]).trim();
  git(source, ["update-ref", `refs/heads/compare-${name}`, sha]);
  return sha;
}

/** What a person reads before they say yes. */
export function comparisonText({ times, stories }: Comparison): string {
  const runs = stories.length * times * SIDES.length;
  const most = stories.reduce((sum, { config: { agent } }) => {
    return sum + ("max_usd" in agent ? agent.max_usd : 0) * times * SIDES.length;
  }, 0);
  const models = [...new Set(stories.map(({ config }) => config.agent.model))].join(", ");
  return `${runs} runs of an agent. Stories: ${stories.length}. Each one runs ${times}× with the brief and ${times}× without it. Model: ${models}. The largest cost is $${most.toFixed(2)}.`;
}

/** Runs everything, one after the other, in a folder that is no part of the runs of this computer. */
export async function runComparison(
  comparison: Comparison,
  options: Pick<
    PreviewOptions,
    "run" | "environment" | "data" | "modelKey" | "signal" | "agent" | "now"
  > & { log: (line: string) => void },
): Promise<Result[]> {
  const { times, stories, source, root } = comparison;
  const { run, environment, signal, log, now } = options;
  const data = join(root, "data");
  mkdirSync(data);
  for (const name of ["images", "programs", "cache"]) {
    const real = join(options.data, name);
    if (existsSync(real)) symlinkSync(real, join(data, name));
  }
  const journal = openJournal({ data, ...(now && { now }) });
  // The sides take turns, so that a slow hour of the model does not count for only one of them.
  const all = Array.from({ length: times }, (_, time) =>
    stories.flatMap((story) =>
      (time % 2 === 0 ? SIDES : SIDES.toReversed()).map((side) => ({ story, side })),
    ),
  ).flat();
  const results: Result[] = [];
  for (const [index, { story, side }] of all.entries()) {
    if (signal?.aborted) break;
    const workItem = { ...story.items[side], issue: index + 1 };
    const claimed = journal.claim({
      ...{ repository: "forge/compare", runtime: "claude-code", workItem },
      limit: "max_usd" in story.config.agent ? story.config.agent.max_usd : 0,
      request: {
        ...{ clone: source, baseBranch: "main", textDigest: "0".repeat(64) },
        ...{ head: null, by: "service" },
      },
    });
    if (!claimed.acquired) throw new ExplainedError("Another comparison runs in this folder.");
    const { lease } = claimed;
    const admitted = {
      ...{ repo: "forge/compare", baseBranch: "main", config: story.config },
      ...{ workItem, textDigest: "0".repeat(64) },
    };
    const done = await preview({ ...options, data, source, story: admitted, lease });
    let { record } = done;
    let problem = done.ok ? undefined : done.reason;
    if (done.ok) {
      try {
        const workspace = workspaceOf(data, lease.get());
        const { proof } = await proveCandidate({
          ...{ run, environment, data, workspace, lease, log: () => {}, signal },
        });
        const proven = proof.criteria.filter(({ status }) => status === "proven").length;
        record = { ...record, proven };
        problem = proof.failed?.reason;
      } catch (error) {
        if (!(error instanceof ExplainedError)) throw error;
        problem = error.message;
      }
    }
    lease.release();
    const result = { story, side, record };
    results.push(result);
    // Now, because what was paid for must not get lost when somebody stops the rest.
    log(`${index + 1}/${all.length}  ${lineOf(result)}${problem ? `. ${problem}` : ""}`);
  }
  return results;
}

const NAMES = { with: "with the brief", without: "without it" };
const lineOf = ({ story, side, record }: Result) =>
  `${story.title}, ${NAMES[side]}: ${sumOf([{ story, side, record }])}${side === "with" && record.brief !== "used" ? " (there was no brief)" : ""}`;

/** The proven criteria, the cost and the tokens of some runs, in one line. */
function sumOf(results: Result[]): string {
  const sum = (one: (record: RunRecord) => number) =>
    results.reduce((all, { record }) => all + one(record), 0);
  const tokens = results.map(({ record }) => record.used?.tokens ?? null);
  const known = tokens.filter((one) => one !== null);
  const total = (one: (tokens: (typeof known)[number]) => number) =>
    known.reduce((all, each) => all + one(each), 0).toLocaleString("en-US");
  const least = (isLess: boolean) => (isLess ? "at least " : "");
  return [
    `${sum(({ proven }) => proven ?? 0)} of ${sum(({ criteria }) => criteria ?? 0)} proven`,
    `${least(results.some(({ record }) => !record.whole))}$${sum(({ usd }) => usd ?? 0).toFixed(3)}`,
    `${least(known.length < tokens.length)}${total((one) => one.input + one.cacheRead + one.cacheWrite)} tokens in and ${total((one) => one.output)} out`,
  ].join(", ");
}

/** Both sides, and what happened where the brief did not name a file that the story needs. */
export function resultText(stories: Story[], results: Result[]): string {
  const both = (some: Result[]) =>
    SIDES.map((side) => `  ${NAMES[side]}: ${sumOf(some.filter((one) => one.side === side))}`);
  const wrong = stories.filter(({ missed }) => missed.length > 0);
  return [
    `After ${results.length} runs:`,
    ...both(results),
    ...wrong.flatMap((story) => [
      "",
      `"${story.title}" needs files that the brief does not name: ${story.missed.join(", ")}`,
      ...both(results.filter((one) => one.story === story)),
    ]),
  ].join("\n");
}
