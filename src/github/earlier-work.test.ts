import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeEarlierWork } from "./earlier-work.js";
import { createGit } from "./git.js";

const BRANCH = "forge/issue-8";
const BOT = "41898282+github-actions[bot]@users.noreply.github.com";
const BYTES = Buffer.from([0, 255, 254, 10, 13, 128]);

let root: string;
let baseSha: string;

const at = (...path: string[]) => join(root, ...path);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: at("work"), encoding: "utf8", stdio: "pipe" });
/** One commit on what is checked out, and gives its id. */
function commit(files: Record<string, string | Buffer>, email = "ana@test", trailer = "") {
  for (const [name, text] of Object.entries(files)) writeFileSync(at("work", name), text);
  git("add", "--all");
  const who = ["-c", "user.name=x", "-c", `user.email=${email}`];
  git(...who, "commit", "--quiet", "--message", `x${trailer}`);
  return git("rev-parse", "HEAD").trim();
}
const byForge = (files: Record<string, string | Buffer>) =>
  commit(files, BOT, "\n\nForge-Issue: 8");
const push = (branch: string) => git("push", "--quiet", at("r.git"), `HEAD:refs/heads/${branch}`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-earlier-test-"));
  mkdirSync(at("work"));
  git("init", "--quiet", "--bare", at("r.git"));
  git("init", "--quiet", "--initial-branch=main");
  baseSha = commit({ "a.txt": "one\ntwo\nthree\nfour\nfive\n" });
  push("main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write() {
  const file = at("changes.patch");
  const folder = mkdtempSync(at("git-"));
  const url = `file://${at("r.git")}`;
  const found = writeEarlierWork(createGit(folder, url, "t"), { issue: 8, baseSha }, BRANCH, file);
  expect(existsSync(file)).toBe(found);
  return found;
}
/** Puts the patch in a clean copy of the base commit of the run. */
function apply() {
  git("checkout", "--quiet", "--force", "--detach", baseSha);
  git("clean", "--quiet", "-fd");
  git("apply", at("changes.patch"));
  return (name: string) =>
    existsSync(at("work", name)) ? readFileSync(at("work", name)) : undefined;
}

it("gives the last work of Forge on the newest base, without the commits of people", () => {
  byForge({ "a.txt": "ONE\ntwo\nthree\nfour\nfive\n", "b.png": BYTES });
  commit({ "person.txt": "mine\n" });
  push(BRANCH);
  git("checkout", "--quiet", "--detach", baseSha);
  baseSha = commit({ "a.txt": "one\ntwo\nthree\nfour\nFIVE\n", "new.txt": "base\n" });
  push("main");
  expect(write()).toBe(true);
  const read = apply();
  expect(read("a.txt")?.toString()).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
  expect(read("b.png")).toEqual(BYTES);
  expect(read("new.txt")?.toString()).toBe("base\n");
  expect(read("person.txt")).toBeUndefined();
});

it("gives nothing when the work does not fit the base any more, or is in it already", () => {
  const work = byForge({ "a.txt": "ONE\ntwo\nthree\nfour\nfive\n" });
  push(BRANCH);
  const first = baseSha;
  git("checkout", "--quiet", "--detach", first);
  baseSha = commit({ "a.txt": "other\ntwo\nthree\nfour\nfive\n" });
  push("main");
  expect(write()).toBe(false);
  baseSha = work;
  expect(write()).toBe(false);
});

it("gives nothing without a branch, or without a commit of Forge for this issue", () => {
  expect(write()).toBe(false);
  commit({ "a.txt": "by a person\n" }, "ana@test", "\n\nForge-Issue: 8");
  commit({ "a.txt": "another issue\n" }, BOT, "\n\nForge-Issue: 88");
  push(BRANCH);
  expect(write()).toBe(false);
});
