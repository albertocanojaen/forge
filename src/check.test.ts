import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { check } from "./check.js";

let folder: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
    cwd: folder,
    encoding: "utf8",
    stdio: "pipe",
  });
const commit = (files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  git("add", "--all");
  git("commit", "--quiet", "-m", "x");
};
const run = (...args: string[]) => {
  const lines: string[] = [];
  const code = check({ args, folder, log: (line) => lines.push(line) });
  return { code, text: lines.join("\n") };
};
const RULES = `restrictions:
  - id: web-apart
    rule: The page never uses the database.
    checks: [{ kind: imports, in: [web/**], never: [db] }]
  - { id: kind, rule: Be kind. }
`;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-check-"));
  git("init", "--quiet", "--initial-branch=develop");
  commit({ "forge.yml": RULES, "web/old.ts": 'import "db";' });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("AC5 of #143 fails for what a pull request breaks, and not for what was wrong before", () => {
  git("switch", "--quiet", "-c", "feature");
  commit({ "web/old.ts": 'import "db";\nconst a = 1;', "web/new.ts": 'import "react";' });
  expect(run("--base", "develop")).toEqual({
    code: 0,
    text: "2 files keep the 1 restrictions with a check. A person checks the other 1.",
  });
  commit({ "web/new.ts": 'import "db/client";' });
  const { code, text } = run("--base", "develop");
  expect(code).toBe(1);
  expect(text).toContain('`"web/new.ts"` breaks `web-apart`: it imports `"db/client"`');
  expect(text).toContain("The page never uses the database.");
  expect(text).not.toContain("old.ts");
});

it("AC5 of #143 takes the restrictions of the base, so a change cannot remove what it breaks", () => {
  git("switch", "--quiet", "-c", "feature");
  commit({ "forge.yml": "version: 1\n", "web/new.ts": 'import "db";' });
  expect(run("--base", "develop").code).toBe(1);
});

it("checks all files without a base, and says what is wrong with the call", () => {
  expect(run().text).toContain("web/old.ts");
  expect(run("--base", "nothing").code).toBe(2);
  expect(run("--fast").code).toBe(2);
});
