import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readSessions, repoOfFolder } from "./sessions.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-sessions-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const line = (id: string, cwd: string, timestamp = "2026-12-24T10:00:00Z", text = "x") => {
  const usage = {
    ...{ input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    output_tokens: 1,
  };
  const message = { id, model: "m", content: text, usage };
  return JSON.stringify({ type: "assistant", timestamp, cwd, message });
};
const write = (path: string, ...lines: string[]) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), `${lines.join("\n")}\n`);
};
const SINCE = Date.parse("2026-12-01T00:00:00Z");
const repoOf = async (folder: string) => ({ "/shop": "o/shop", "/site": "o/site" })[folder];
const read = () => readSessions({ folder: root, repoOf }, "O/Shop", SINCE);

it("AC1 of #216 counts an answer once, also when a log or a continued session repeats it", async () => {
  write("a/1.jsonl", line("m1", "/shop"), line("m1", "/shop"), line("m2", "/shop"));
  write("a/2.jsonl", line("m2", "/shop"));
  write("a/1/subagents/3.jsonl", line("m3", "/shop"));
  expect(await read()).toMatchObject({ calls: 3, skipped: 0 });
});

it("AC1 of #216 counts only this repo and this time, and knows a session whose folder is gone", async () => {
  write("a/1.jsonl", line("m1", "/gone"), line("m2", "/shop"), line("m3", "/site"));
  write("a/2.jsonl", line("m4", "/gone"), line("m5", "/shop", "2026-11-01T00:00:00Z"));
  write("a/3.jsonl", line("m6", "/gone"));
  write("a/old.jsonl", line("m7", "/shop"));
  utimesSync(join(root, "a/old.jsonl"), 1, 1);
  // m1 and m4, because the rest of their session was for the shop, and m2.
  expect((await read()).calls).toBe(3);
});

it("AC4 of #216 says how many lines it left out, and goes on after them", async () => {
  write(
    "a/1.jsonl",
    "\0\0",
    line("m1", "/shop"),
    line("m2", "/shop").slice(9),
    line("m3", "/shop"),
  );
  expect(await read()).toMatchObject({ calls: 2, skipped: 2 });
});

it("AC4 of #216 ends a line only where Claude Code does, and reads long ones", async () => {
  const text = `é\u2028\u2029${"y".repeat(200_000)}`;
  write("a/1.jsonl", line("m1", "/shop", undefined, text), line("m2", "/shop"));
  expect(await read()).toMatchObject({ calls: 2, skipped: 0 });
});

it("AC1 of #216 says what to do when there are no logs", async () => {
  const none = { folder: join(root, "none"), repoOf };
  await expect(readSessions(none, "o/shop", SINCE)).rejects.toThrow("Use Claude Code once");
});

it.each([
  ["git@github.com:O/Shop.js.git", "o/shop.js"],
  ["https://github.com/o/shop", "o/shop"],
  ["https://gitlab.com/o/shop", undefined],
])("AC1 of #216 finds the repo of a folder with %s", async (address, repo) => {
  execFileSync("git", ["init", "--quiet", root]);
  execFileSync("git", ["-C", root, "remote", "add", "origin", address]);
  expect(await repoOfFolder(root)).toBe(repo);
  expect(await repoOfFolder(join(root, "gone"))).toBeUndefined();
});
