import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { takeSnapshot } from "../agent/snapshot.js";
import type { AgentRun } from "../core/agent-run.js";
import { type Environment, fingerprintOf } from "../core/environment.js";
import { type Execution, newExecution } from "../core/execution.js";
import { SCREENSHOTS_FILE } from "../core/screenshots.js";
import { RESULTS_FILE } from "../core/test-report.js";
import { parseWorkItem, type WorkItem } from "../core/work-item.js";
import { createRun } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { digestOf } from "../github/starter.js";
import { dataFolder } from "../server/repo-list.js";
import type { AdmissionGitHub } from "./admission.js";
import { acceptCandidate, loadCandidate } from "./candidate.js";
import { type LocalOptions, local } from "./command.js";
import { openJournal } from "./journal.js";
import type { Starter } from "./local-agent.js";
import type { Queue } from "./queue.js";
import { saveStory } from "./record.js";
import { digestOfFile, evidenceFile, evidenceFolder } from "./verify.js";
import { missingCapability } from "./worker.js";
import { prepareWorkspace, type Workspace, workspaceOf } from "./workspace.js";

const environment: Environment = {
  ...{ version: 1, image: `sha256:${"1".repeat(64)}`, node: "24.0.0", install: "npm ci" },
  manager: { name: "npm", version: "11.0.0" },
  lockfile: { path: "package-lock.json", sha256: "2".repeat(64) },
  ...{ test: "npm test", checks: [] },
};
/** The files of tests that ran, without a worker. They are for this patch, as real ones are. */
function saveEvidence(workspace: Workspace, execution: Execution, workItem: WorkItem) {
  const folder = evidenceFolder(workspace, execution);
  mkdirSync(folder, { recursive: true });
  const { candidate } = loadCandidate(workspace, execution);
  const tests = workItem.criteria.map(({ id }) => ({
    ...{ name: `${id} works`, status: "passed" as const, criteria: [id] },
  }));
  const report = { passed: tests.length, failed: 0, skipped: 0, tests };
  writeFileSync(join(folder, RESULTS_FILE), JSON.stringify({ report }));
  writeFileSync(join(folder, SCREENSHOTS_FILE), JSON.stringify({ saved: [], skipped: [] }));
  writeFileSync(
    evidenceFile(workspace, execution),
    JSON.stringify({
      ...{ version: 1, identity: candidate.identity, patch: candidate.patch.sha256 },
      ...{ environment, fingerprint: fingerprintOf(environment) },
      results: digestOfFile(join(folder, RESULTS_FILE)),
      screenshots: digestOfFile(join(folder, SCREENSHOTS_FILE)),
      at: new Date().toISOString(),
    }),
  );
}

export const run = createRun(userEnvironment(process.env));
const real = dataFolder(process.env);
/** In CI the job \`worker\` must run these tests, so there a missing worker is an error. */
export const canRun =
  process.env.FORGE_WORKER_TEST === "1" || !(await missingCapability({ run, data: real }));

const shift = Math.floor(Math.random() * 1_000_000_000);
/** The clock of this file of tests. The number of a run comes from it, and systemd knows all runs. */
export const now = () => Date.now() + shift;

/** A project whose commands are scripts of Node, and what it takes to work on it here. */
export function createProject(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "forge-local-test-"));
  const [repo, data] = [join(root, "repo"), join(root, "data")];
  mkdirSync(repo);
  mkdirSync(data);
  for (const name of ["images", "programs"]) {
    if (existsSync(join(real, name))) symlinkSync(join(real, name), join(data, name));
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      ...{ cwd: repo, encoding: "utf8" },
    }).trim();
  const write = (folder: string, all: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(all)) {
      const file = join(folder, name);
      mkdirSync(dirname(file), { recursive: true });
      if (text === null) rmSync(file);
      else writeFileSync(file, text);
    }
  };
  write(repo, { "package.json": "{}", "package-lock.json": "{}", ...files });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  const baseSha = git("rev-parse", "HEAD");
  // Tests run next to each other, and systemd knows all their workers.
  let last = now() * 10;
  const bodyOf = (criteria = "- AC1: It works.") => `## Acceptance criteria\n\n${criteria}`;
  const story = (criteria?: string) =>
    parseWorkItem({ ...{ issue: 9, title: "Add a cart", baseSha }, body: bodyOf(criteria) });
  function finish(
    execution: Execution,
    workItem: WorkItem,
    changes: Record<string, string | null>,
  ) {
    const workspace = prepareWorkspace({ data, id: execution, source: repo, baseSha });
    write(workspace.checkout, changes);
    const snapshot = takeSnapshot(workspace.checkout, join(workspace.root, "base.git"), baseSha);
    const work: AgentRun = { status: "ok", summary: "Done.", costUsd: 0.1, durationMs: 5 };
    writeFileSync(join(workspace.results, "run.json"), JSON.stringify(work));
    writeFileSync(join(workspace.results, "changes.patch"), snapshot.diff());
    saveStory(workspace, workItem);
    return { workItem, execution, workspace, loaded: acceptCandidate(workspace, execution) };
  }
  /** A fake GitHub with the story, which only answers, and what was asked. */
  function gitHub(criteria?: string) {
    const calls: string[] = [];
    const answers: AdmissionGitHub = {
      me: async () => ({ id: 7, login: "ana" }),
      defaultBranch: async () => "main",
      issue: async () => ({ open: true, title: "Add a cart", body: bodyOf(criteria) }),
      permissionOf: async () => "write",
      readFile: async (path, sha) => git("show", `${sha}:${path}`),
      branchTip: async (branch) => (branch === "main" ? baseSha : undefined),
      openPullRequests: async () => [],
      openBlockers: async () => [],
      commentsBefore: async () => [],
    };
    const github = new Proxy(answers, {
      get(target, name: keyof AdmissionGitHub) {
        // `await` looks for it.
        if (String(name) !== "then") calls.push(name);
        return target[name];
      },
    });
    return { github, calls, answers };
  }
  /** `forge local …` for this project, with a person who says yes. The agent is a script of Node. */
  async function forge(args: string[], agent = "", change: Partial<LocalOptions> = {}) {
    const program = join(root, `claude-${++last}`);
    writeFileSync(program, `#!/usr/bin/env node\n${agent}`, { mode: 0o755 });
    const lines: string[] = [];
    const asked: string[] = [];
    const environment = {
      ...{
        ...process.env,
        XDG_CONFIG_HOME: join(root, "config"),
        ANTHROPIC_API_KEY: "sk-not-a-real-key",
      },
    };
    const code = await local({
      ...{ args, folder: repo, log: (line) => lines.push(line), run, data, environment, now },
      ask: async (question) => {
        asked.push(question);
        return true;
      },
      github: async () => gitHub().github,
      agent: { program },
      ...change,
    });
    return { code, text: lines.join("\n"), asked };
  }
  return {
    ...{ root, repo, data, baseSha, git, gitHub, forge },
    /** A run whose agent made these changes, up to the checked patch. */
    candidate(changes: Record<string, string | null>, criteria?: string) {
      const workItem = story(criteria);
      const execution = newExecution({
        ...{ repository: "o/r", mode: "local", runtime: "claude-code", run: ++last, workItem },
      });
      return finish(execution, workItem, changes);
    },
    /** A story that has a run, but no work yet. */
    claimed(criteria?: string, by: Starter = "service", head: string | null = null) {
      const claimed = openJournal({ data, now: () => ++last }).claim({
        ...{ repository: "o/r", runtime: "claude-code", limit: 5 },
        workItem: story(criteria),
        request: {
          clone: repo,
          baseBranch: "main",
          textDigest: digestOf("Add a cart", bodyOf(criteria)),
          head,
          by,
        },
      });
      if (!claimed.acquired) throw new Error("Another run has the story.");
      return claimed.lease;
    },
    /** The same as a run that `forge local preview` left. */
    previewed(
      changes: Record<string, string | null>,
      criteria?: string,
      by: Starter = "service",
      head: string | null = null,
    ) {
      const lease = this.claimed(criteria, by, head);
      const one = finish(lease.get(), story(criteria), changes);
      lease.enter("implementing");
      lease.spend(0.1);
      lease.enter("candidate");
      return { ...one, lease };
    },
    /** The tests of a patch pass, but no test really ran. */
    pass(run: number) {
      const lease = openJournal({ data, now: () => ++last }).resume(run);
      const workspace = workspaceOf(data, lease.get());
      lease.enter("verifying");
      saveEvidence(workspace, lease.get(), story());
      lease.enter("verified");
      lease.release();
    },
    /** The same as a run whose tests ran and passed, but no test really did. */
    verified(changes: Record<string, string | null>, head: string | null = null) {
      const one = this.previewed(changes, undefined, "command", head);
      one.lease.enter("verifying");
      saveEvidence(one.workspace, one.lease.get(), one.workItem);
      one.lease.enter("verified");
      one.lease.release();
      return one;
    },
    attempts: () =>
      existsSync(join(data, "attempts")) ? readdirSync(join(data, "attempts")).sort() : [],
    remove() {
      execFileSync("chmod", ["-R", "u+rwX", root]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** What Claude Code prints at the end. */
export const agentEnds = (usd = 0.12) =>
  `console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: ${usd}, result: "Done." }));`;
export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("It did not happen in 10 seconds.");
}
/** One round of the service, with all that it starts. */
export async function round(queue: Pick<Queue, "round" | "idle">): Promise<void> {
  await queue.round();
  await queue.idle();
}
