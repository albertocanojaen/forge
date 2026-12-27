import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answer, createFileTools, FILE_TOOLS } from "./file-tools.js";

let root: string;
let repo: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "forge-file-tools-test-")));
  repo = join(root, "repo");
  for (const folder of ["src", ".git", "node_modules/x"])
    mkdirSync(join(repo, folder), { recursive: true });
  const files = {
    "a.txt": "one\ntwo\nthree\n",
    "src/b.ts": "const two = 2;\n",
    ".git/config": "two SECRET",
    "node_modules/x/index.js": "two",
    "../outside.txt": "SECRET",
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const tools = () => createFileTools(repo);

it("AC1 of #25 reads a file with the numbers of its lines, or only a part of it", () => {
  expect(tools()("read_file", { path: "a.txt" })).toEqual({
    type: "text",
    text: "1\tone\n2\ttwo\n3\tthree",
  });
  expect(tools()("read_file", { path: "a.txt", from: 2, lines: 1 })).toEqual({
    type: "text",
    text: "2\ttwo\n[3 lines in all. Read on from 3.]",
  });
});

it("AC1 of #25 gives an image as an image, for the screenshots of a review", () => {
  writeFileSync(join(repo, "shot.png"), Buffer.from([1, 0, 2]));
  expect(tools()("read_file", { path: "shot.png" })).toEqual({
    ...{ type: "image", mimeType: "image/png" },
    data: Buffer.from([1, 0, 2]).toString("base64"),
  });
});

it("AC1 of #25 lists and searches without .git and node_modules, and follows no link", () => {
  symlinkSync(root, join(repo, "link"));
  symlinkSync(join(root, "outside.txt"), join(repo, "link.txt"));
  expect(tools()("list_files", {})).toEqual({ type: "text", text: "a.txt\nsrc/b.ts" });
  expect(tools()("list_files", { glob: "src/**" })).toEqual({ type: "text", text: "src/b.ts" });
  expect(tools()("search_text", { text: "two" })).toEqual({
    type: "text",
    text: "a.txt:2\ttwo\nsrc/b.ts:1\tconst two = 2;",
  });
  expect(tools()("search_text", { text: "SECRET" })).toEqual({
    type: "text",
    text: "Nothing found.",
  });
});

it.each([
  ["a path out of the repo", "../outside.txt", "outside the repo"],
  ["a full path", "/proc/self/environ", "outside the repo"],
  ["a link out of the repo", "link.txt", "outside the repo"],
  ["a file behind a linked folder", "link/outside.txt", "outside the repo"],
  ["the folder .git", ".git/config", ".git cannot be read"],
  ["a folder", "src", "not a file"],
  ["a file that is not there", "none.txt", "no such file"],
])("AC1 of #25 does not read %s", (_name, path, message) => {
  symlinkSync(root, join(repo, "link"));
  symlinkSync(join(root, "outside.txt"), join(repo, "link.txt"));
  expect(() => tools()("read_file", { path })).toThrow(message);
});

it("AC1 of #25 cuts off what is too long, and says so", () => {
  writeFileSync(join(repo, "long.txt"), "x".repeat(70_000));
  writeFileSync(join(repo, "many.txt"), "match\n".repeat(300));
  const long = tools()("read_file", { path: "long.txt" });
  expect(long).toMatchObject({ text: expect.stringContaining("[Cut off here.") });
  const many = tools()("search_text", { text: "match" });
  expect(many).toMatchObject({ text: expect.stringContaining("[There are more.") });
});

it("AC1 of #25 says what is wrong with the input", () => {
  expect(() => tools()("read_file", { path: "a.txt", from: 0 })).toThrow("Wrong input.");
  expect(() => tools()("read_file", { file: "a.txt" })).toThrow("Wrong input.");
});

it("AC1 of #25 answers as an MCP server, also when it runs as a program", () => {
  const ask = (id: number, method: string, params: object = {}) =>
    JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const messages = [
    ask(1, "initialize", { protocolVersion: "2025-06-18" }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    "not JSON",
    ask(2, "tools/list"),
    ask(3, "tools/call", { name: "read_file", arguments: { path: "a.txt", lines: 1 } }),
    ask(4, "tools/call", { name: "read_file", arguments: { path: "../outside.txt" } }),
    ask(5, "tools/call", { name: "shell", arguments: {} }),
    ask(6, "resources/read", { uri: "file:///etc/passwd" }),
  ];
  const run = tools();
  const replies = messages.flatMap((message) => answer(run, message) ?? []);
  const [start, list, good, outside, unknown, other] = replies.map((reply) => JSON.parse(reply));
  expect(replies).toHaveLength(6);
  expect(start.result.protocolVersion).toBe("2025-06-18");
  expect(list.result.tools.map(({ name }: { name: string }) => name)).toEqual(FILE_TOOLS);
  expect(good.result).toMatchObject({ isError: false, content: [{ type: "text" }] });
  expect(outside.result.isError).toBe(true);
  expect(unknown.result.isError).toBe(true);
  expect(other.error.code).toBe(-32601);

  const program = join(import.meta.dirname, "file-tools.ts");
  const input = `${messages.join("\n")}\n`;
  const output = execFileSync(process.execPath, [program, repo], { input, encoding: "utf8" });
  expect(output.trim().split("\n")).toEqual(replies);
});
