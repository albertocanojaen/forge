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
import { type Execution, newExecution } from "../core/execution.js";
import { parseWorkItem, type WorkItem } from "../core/work-item.js";
import { createRun } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import { acceptCandidate } from "./candidate.js";
import { openJournal } from "./journal.js";
import { saveStory } from "./record.js";
import { missingCapability } from "./worker.js";
import { prepareWorkspace } from "./workspace.js";

export const run = createRun(userEnvironment(process.env));
const real = dataFolder(process.env);
/** In CI the job \`worker\` must run these tests, so there a missing worker is an error. */
export const canRun =
  process.env.FORGE_WORKER_TEST === "1" || !(await missingCapability({ run, data: real }));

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
  let last = process.pid * 1_000_000 + Math.floor(Math.random() * 100_000);
  const story = (criteria = "- AC1: It works.") =>
    parseWorkItem({
      ...{ issue: 9, title: "Add a cart", baseSha },
      body: `## Acceptance criteria\n\n${criteria}`,
    });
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
  return {
    ...{ root, repo, data, baseSha, git },
    /** A run whose agent made these changes, up to the checked patch. */
    candidate(changes: Record<string, string | null>, criteria?: string) {
      const workItem = story(criteria);
      const execution = newExecution({
        ...{ repository: "o/r", mode: "local", runtime: "claude-code", run: ++last, workItem },
      });
      return finish(execution, workItem, changes);
    },
    /** The same as a run that `forge local preview` left. */
    previewed(changes: Record<string, string | null>, criteria?: string) {
      const claimed = openJournal({ data, now: () => ++last }).claim({
        ...{ repository: "o/r", runtime: "claude-code", limit: 5 },
        workItem: story(criteria),
        request: { clone: repo, baseBranch: "main", textDigest: "x" },
      });
      if (!claimed.acquired) throw new Error("Another run has the story.");
      const { lease } = claimed;
      const one = finish(lease.get(), story(criteria), changes);
      lease.enter("implementing");
      lease.spend(0.1);
      lease.enter("candidate");
      return { ...one, lease };
    },
    attempts: () =>
      existsSync(join(data, "attempts")) ? readdirSync(join(data, "attempts")).sort() : [],
    remove() {
      execFileSync("chmod", ["-R", "u+rwX", root]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
