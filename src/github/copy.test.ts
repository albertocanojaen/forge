import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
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
import { afterEach, beforeEach, expect, it } from "vitest";
import { copyRepo } from "./copy.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-copy-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("AC2 AC6 of #375 copies the files of a commit, without links, history or login", async () => {
  const from = join(folder, "from");
  mkdirSync(from);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", ...args], {
      ...{ cwd: from, encoding: "utf8" },
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    }).trim();
  git("init", "--quiet");
  writeFileSync(join(folder, "secret"), "secret");
  symlinkSync(join(folder, "secret"), join(from, "link"));
  writeFileSync(join(from, "a.txt"), "a\n");
  // Such a filter would run a program, if this computer had one with this name.
  writeFileSync(join(from, ".gitattributes"), "* filter=evil\n");
  git("add", ".");
  git("commit", "--quiet", "--message", "x");

  const to = join(folder, "to");
  const url = `file://${from}`;
  await copyRepo({ url, sha: git("rev-parse", "HEAD"), token: "T0KEN", folder: to });
  expect(readdirSync(to).sort()).toEqual([".gitattributes", "a.txt", "link"]);
  expect(readFileSync(join(to, "a.txt"), "utf8")).toBe("a\n");
  expect(lstatSync(join(to, "link")).isFile()).toBe(true);
  expect(existsSync(join(to, ".git"))).toBe(false);
});

it("AC7 of #375 says why there is no copy, without the login", async () => {
  const url = `file://${join(folder, "nothing")}`;
  const copy = copyRepo({ url, sha: "a".repeat(40), token: "T0KEN", folder: join(folder, "to") });
  await expect(copy).rejects.toThrow(/git fetch failed: .*Try again/);
  await expect(copy).rejects.not.toThrow(/T0KEN|Basic/);
});
