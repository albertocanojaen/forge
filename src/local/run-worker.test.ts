import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ResultFile, readResult, writeResult } from "./run-worker.js";

const END = { type: "end", exitCode: 0, timedOut: false };
const file = (path: string, text: string, runs = false) => [
  { type: "file", path, runs, size: Buffer.byteLength(text) },
  text,
];
const link = (path: string, target: string) => ({ type: "link", path, target });
/** What a worker sends, cut into pieces of a few bytes, as a pipe can do it. */
async function* sent(parts: unknown[], step = 7) {
  const lines = parts
    .flat()
    .map((one) => (typeof one === "string" ? one : `${JSON.stringify(one)}\n`));
  const all = Buffer.from(lines.join(""));
  for (let at = 0; at < all.length; at += step) yield all.subarray(at, at + step);
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-result-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([1, 7, 10_000])("AC1 of #225 reads the files of a worker in pieces of %i", async (step) => {
  const parts = [
    ...[file("a.txt", "é\n\n{}"), file("empty", ""), file("bin/run", "x", true)],
    ...[link("to-a", "a.txt"), END],
  ];
  const { files, end } = await readResult(sent(parts, step));
  expect(end).toEqual({ exitCode: 0, timedOut: false });
  writeResult(root, files);
  expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("é\n\n{}");
  expect(statSync(join(root, "empty")).size).toBe(0);
  expect(statSync(join(root, "bin/run")).mode & 0o111).toBe(0o111);
  expect(readlinkSync(join(root, "to-a"))).toBe("a.txt");
});

describe("AC3 of #225 takes nothing of a result that is", () => {
  it.each<[string, unknown[], RegExp]>([
    ["without an end", [file("a", "1")], /not complete/],
    ["cut off in a file", [{ type: "file", path: "a", runs: false, size: 9 }, "1234"], /complete/],
    ["empty", [], /not complete/],
    ["longer than its end", [END, file("a", "1")], /goes on after its end/],
    ["no JSON", ["hello\n", END], /no file/],
    ["one long line", ["x".repeat(30_000)], /damaged/],
    ["of another kind", [{ type: "device", path: "a" }, END], /no file/],
    ["larger than it may be", [file("a", "1".repeat(3_000)), END], /too large/],
    ["of too many files", [...Array.from({ length: 4 }, (_, i) => file(`f${i}`, "")), END], /many/],
    ...[
      "../a",
      "/etc/a",
      "a/../../b",
      "a//b",
      "./a",
      "",
      ".git/config",
      ".GIT/hooks/x",
      "a\0b",
    ].map((path): [string, unknown[], RegExp] => [
      `at ${JSON.stringify(path)}`,
      [file(path, "1"), END],
      /wrong name/,
    ]),
    ["a link at ../a", [link("../a", "b"), END], /wrong name/],
  ])("%s", async (_name, parts, reason) => {
    const limits = { maxBytes: 2_500, maxFiles: 3 };
    const isLong = /damaged/.test(String(reason));
    await expect(
      readResult(sent(parts, 100), isLong ? { maxBytes: 50_000 } : limits),
    ).rejects.toThrow(reason);
  });

  it("writes through no link, in any order", async () => {
    const outside = join(root, "outside");
    const folder = join(root, "folder");
    for (const parts of [
      [link("a", outside), file("a/b", "1")],
      [file("a/b", "1"), link("a", outside)],
      [link("a", outside), link("a/b", "x")],
      [file("a", "1"), file("a", "2")],
    ]) {
      mkdirSync(folder);
      mkdirSync(outside);
      const { files } = await readResult(sent([...parts, END]));
      expect(() => writeResult(folder, files as ResultFile[])).toThrow(/could not write the files/);
      expect(existsSync(join(outside, "b"))).toBe(false);
      for (const one of [folder, outside]) rmSync(one, { recursive: true });
    }
  });
});
