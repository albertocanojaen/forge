import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { takeSnapshot } from "../agent/snapshot.js";
import type { AgentRun } from "../core/agent-run.js";
import { type Execution, newExecution } from "../core/execution.js";
import { parseWorkItem } from "../core/work-item.js";
import { acceptCandidate, loadCandidate } from "./candidate.js";
import { prepareWorkspace, type Workspace } from "./workspace.js";

let root: string;
let repo: string;
let execution: Execution;
let space: Workspace;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    ...{ cwd: repo, encoding: "utf8" },
  }).trim();
const commit = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  git("add", "--all");
  git("commit", "--quiet", "--message", "x");
  return git("rev-parse", "HEAD");
};
const work: AgentRun = { status: "ok", summary: "Done.", costUsd: 0.1, durationMs: 5 };

function begin(baseSha: string, run: number) {
  const body = "## Acceptance criteria\n\n- AC1: It works.";
  const workItem = parseWorkItem({ issue: 9, title: "Add a cart", body, baseSha });
  execution = newExecution({
    ...{ repository: "o/r", mode: "local", runtime: "claude-code", run, workItem },
  });
  space = prepareWorkspace({ data: root, id: execution, source: repo, baseSha });
}
/** What the job leaves after an agent that changed these files. */
function finish(files: Record<string, string>, run: object = work) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(space.checkout, name, ".."), { recursive: true });
    writeFileSync(join(space.checkout, name), text);
  }
  const snapshot = takeSnapshot(space.checkout, join(space.root, "base.git"), execution.baseSha);
  writeFileSync(join(space.results, "changes.patch"), snapshot.diff());
  writeFileSync(join(space.results, "run.json"), JSON.stringify(run));
}
const put = (name: string, content: string | Buffer) =>
  writeFileSync(join(space.results, name), content);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-candidate-test-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git("init", "--quiet");
  const restriction =
    "restrictions: [{ id: no-db, rule: x, checks: [{ kind: imports, in: ['**'], never: ['db'] }] }]";
  begin(commit({ "a.txt": "1\n2\n3\n", "forge.yml": `${restriction}\n` }), 7);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("AC1 of #226 writes down the request, the sizes and the content of a good result", () => {
  finish({ "a.txt": "1\n2\nnew\n", "b.txt": "b\n" });
  const { candidate, patchFile, work: read } = acceptCandidate(space, execution);
  const seen = (name: string) => {
    const bytes = readFileSync(join(space.results, name));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return { bytes: bytes.length, sha256 };
  };
  const { repository, issue, digest, baseSha } = execution;
  expect(candidate).toEqual({
    version: 1,
    identity: { repository, issue, digest, baseSha, run: 7, attempt: 1, round: 1 },
    ...{ patch: seen("changes.patch"), run: seen("run.json"), paths: ["a.txt", "b.txt"] },
  });
  expect(read).toEqual(work);
  expect(loadCandidate(space, execution)).toEqual({ candidate, patchFile, work });
  expect(readdirSync(space.root).sort()).toEqual(["base.git", "checkout", "results"]);
});

describe("AC2 of #226 takes no candidate", () => {
  /** Everything about it is wrong in one way, and nothing stays that says it is good. */
  function expectRefused(reason: RegExp) {
    expect(() => acceptCandidate(space, execution)).toThrow(reason);
    expect(existsSync(join(space.results, "candidate.json"))).toBe(false);
    expect(() => loadCandidate(space, execution)).toThrow(/no patch that passed the checks/);
  }

  it.each<[string, () => void, RegExp]>([
    [
      "from a link",
      () => {
        const [from, to] = [join(space.results, "changes.patch"), join(root, "elsewhere")];
        writeFileSync(to, readFileSync(from));
        rmSync(from);
        symlinkSync(to, from);
      },
      /changes\.patch: This is a link/,
    ],
    ["that is too large", () => put("run.json", " ".repeat(1_000_001)), /larger than 1000000/],
    ["without a patch", () => rmSync(join(space.results, "changes.patch")), /missing or empty/],
    ["with an empty patch", () => put("changes.patch", ""), /missing or empty/],
    ["with a damaged run.json", () => put("run.json", "{"), /run\.json is damaged/],
    [
      "with something more in run.json",
      () => put("run.json", JSON.stringify({ ...work, issue: 10 })),
      /run\.json is damaged/,
    ],
    [
      "of an agent that did not end well",
      () => put("run.json", JSON.stringify({ ...work, status: "limit_reached" })),
      /ended as "limit_reached"/,
    ],
    ["that is no patch", () => put("changes.patch", "hello\n"), /does not fit the commit/],
    [
      "with a path that leads out",
      () => {
        const patch = readFileSync(join(space.results, "changes.patch"), "utf8");
        put("changes.patch", patch.replaceAll("b.txt", "../b.txt"));
      },
      /cannot be changed by a run|does not fit/,
    ],
    [
      "with other text around the patch",
      () => {
        const patch = readFileSync(join(space.results, "changes.patch"), "utf8");
        put("changes.patch", `A note\n${patch}`);
      },
      /not for the commit of this run/,
    ],
  ])("%s", (_name, change, reason) => {
    finish({ "b.txt": "b\n" });
    // A good one from before does not count any more.
    acceptCandidate(space, execution);
    change();
    expectRefused(reason);
  });

  it("with a patch for another base, also when git could apply it", () => {
    const lines = (change: Record<number, string>) =>
      Array.from({ length: 30 }, (_, i) => `${change[i] ?? i}\n`).join("");
    const first = commit({ "a.txt": lines({}) });
    const other = commit({ "a.txt": lines({ 25: "other" }) });
    begin(first, 8);
    finish({ "a.txt": lines({ 5: "new" }) });
    const [patch, run] = ["changes.patch", "run.json"].map((name) =>
      readFileSync(join(space.results, name)),
    );
    acceptCandidate(space, execution);
    begin(other, 9);
    put("changes.patch", patch ?? "");
    put("run.json", run ?? "");
    expectRefused(/The patch is not for the commit of this run/);
  });

  it("whose files changed after the checks, or that is of another attempt", () => {
    finish({ "b.txt": "b\n" });
    acceptCandidate(space, execution);
    const reason = /changed after the checks, or are from another run/;
    expect(() => loadCandidate(space, { ...execution, attempt: 2 })).toThrow(reason);
    expect(() => loadCandidate(space, { ...execution, digest: "0".repeat(64) })).toThrow(reason);
    const file = join(space.results, "changes.patch");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
    expect(() => loadCandidate(space, execution)).toThrow(reason);
  });
});

it.each([
  ["a protected path", { ".github/workflows/x.yml": "x" }, /\.github\/workflows\/x\.yml.*/],
  ["the settings", { "forge.yml": "review: true\n" }, /forge\.yml/],
])("AC3 of #226 says what a person has to do about %s", (_name, files, path) => {
  finish(files);
  expect(() => acceptCandidate(space, execution)).toThrow(path);
  expect(() => acceptCandidate(space, execution)).toThrow(
    /Change them by hand, or change the issue/,
  );
});

it("AC3 of #226 keeps the restrictions of the base commit", () => {
  finish({ "b.ts": 'import x from "db";\n' });
  expect(() => acceptCandidate(space, execution)).toThrow(/break a restriction of this project/);
});
