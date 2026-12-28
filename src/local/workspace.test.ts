import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { takeSnapshot } from "../agent/snapshot.js";
import { attemptsFolder, disposeWorkspace, prepareWorkspace, workspaceOf } from "./workspace.js";

let root: string;
let source: string;
let data: string;
let baseSha: string;
const git = (cwd: string, args: string[], input?: string) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    ...{ cwd, encoding: "utf8", input, stdio: "pipe" },
  }).trim();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-workspace-test-"));
  source = join(root, "source");
  data = join(root, "data");
  mkdirSync(source);
  git(source, ["init", "--quiet"]);
  writeFileSync(join(source, "a.txt"), "base\n");
  writeFileSync(join(source, ".gitignore"), ".env\n");
  // What the config of the person names must not run here.
  writeFileSync(join(source, ".gitattributes"), "a.txt filter=spy\n");
  git(source, ["add", "--all"]);
  git(source, ["commit", "--quiet", "--message", "base"]);
  baseSha = git(source, ["rev-parse", "HEAD"]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const prepare = (attempt = 1, sha = baseSha) =>
  prepareWorkspace({ data, id: { run: 7, attempt }, source, baseSha: sha });

it("AC1 of #222 gives each attempt its own files of the commit, and nothing of the person", () => {
  writeFileSync(join(source, "a.txt"), "later\n");
  git(source, ["commit", "--quiet", "--all", "--message", "later"]);
  writeFileSync(join(source, "a.txt"), "not committed\n");
  writeFileSync(join(source, "new.txt"), "x");
  writeFileSync(join(source, ".env"), "SECRET=1");
  git(source, ["config", "http.https://github.com/.extraheader", "Authorization: secret"]);
  git(source, ["config", "filter.spy.smudge", `touch '${join(root, "ran")}'; cat`]);
  mkdirSync(join(source, ".git/hooks"), { recursive: true });
  const hook = `#!/bin/sh\ntouch '${join(root, "ran")}'\n`;
  writeFileSync(join(source, ".git/hooks/post-checkout"), hook, { mode: 0o755 });

  const [first, second] = [prepare(1), prepare(2)];
  for (const { checkout } of [first, second]) {
    expect(readdirSync(checkout).sort()).toEqual([".git", ".gitattributes", ".gitignore", "a.txt"]);
    expect(readFileSync(join(checkout, "a.txt"), "utf8")).toBe("base\n");
    expect(git(checkout, ["rev-parse", "HEAD"])).toBe(baseSha);
    expect(git(checkout, ["config", "--local", "--list"])).not.toMatch(/secret|filter|remote/i);
    // It needs nothing of the repo that it comes from, and has no other commit of it.
    expect(existsSync(join(checkout, ".git/objects/info/alternates"))).toBe(false);
    expect(git(checkout, ["rev-list", "--all", "--count", "HEAD"])).toBe("1");
  }
  expect(existsSync(join(root, "ran"))).toBe(false);
  writeFileSync(join(first.checkout, "a.txt"), "agent\n");
  expect(readFileSync(join(second.checkout, "a.txt"), "utf8")).toBe("base\n");
  expect(readFileSync(join(source, "a.txt"), "utf8")).toBe("not committed\n");
  // The job that runs the agent takes it as a clean copy.
  const snapshot = takeSnapshot(second.checkout, join(root, "base.git"), baseSha);
  expect(snapshot.diff()).toHaveLength(0);
});

it("AC2 of #222 stops without a file when the commit is not there", () => {
  expect(() => prepare(1, "b".repeat(40))).toThrow(/is not in .* Run `git fetch` there/);
  expect(readdirSync(attemptsFolder(data))).toEqual([]);
  expect(() => prepare(1, "--upload-pack=x")).toThrow("This is not a commit.");
});

it.each(["..", ".git"])("AC2 of #222 writes nothing outside for a file in %s", (folder) => {
  const blob = git(source, ["hash-object", "-w", "--stdin"], "bad\n");
  const inner = git(source, ["mktree"], `100644 blob ${blob}\tbad.txt\n`);
  const tree = git(source, ["mktree"], `040000 tree ${inner}\t${folder}\n`);
  const sha = git(source, ["commit-tree", tree, "-m", "bad"]);
  expect(() => prepare(1, sha)).toThrow(/a name that is not safe/);
  const files = readdirSync(data, { recursive: true, encoding: "utf8" });
  expect(files).toEqual(["attempts"]);
});

it("AC3 of #222 removes only the folder of that attempt", () => {
  const [first, second] = [prepare(1), prepare(2)];
  writeFileSync(join(first.results, "run.json"), "{}");
  expect(() => prepare(2)).toThrow("EEXIST");
  disposeWorkspace(data, { run: 7, attempt: 1 });
  disposeWorkspace(data, { run: 7, attempt: 1 });
  expect([existsSync(first.root), existsSync(second.checkout)]).toEqual([false, true]);
  for (const run of [0, -1, 1.5, Number.NaN]) {
    expect(() => workspaceOf(data, { run, attempt: 1 })).toThrow();
  }
  expect(existsSync(join(source, "a.txt"))).toBe(true);
});
