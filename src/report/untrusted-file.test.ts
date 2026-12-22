import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readUntrustedFile } from "./untrusted-file.js";

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-file-test-"));
  folder = join(root, "checkout");
  mkdirSync(join(folder, "reports"), { recursive: true });
  writeFileSync(join(folder, "reports/a.xml"), "é123");
  writeFileSync(join(root, "secret.xml"), "secret");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string, maxBytes = 100) => readUntrustedFile(folder, path, maxBytes);

it("AC2 reads a normal file up to the limit", () => {
  expect(read("reports/a.xml", 5)).toBe("é123");
  expect(() => read("reports/a.xml", 4)).toThrow("larger than 4 bytes");
});

it("AC4 gives nothing when there is no file", () => {
  expect(read("reports/b.xml")).toBeUndefined();
  expect(read("nothing/b.xml")).toBeUndefined();
});

it("AC4 follows no link and leaves the folder in no other way", () => {
  symlinkSync(join(root, "secret.xml"), join(folder, "file.xml"));
  symlinkSync("reports", join(folder, "inside"));
  symlinkSync(root, join(folder, "outside"));
  symlinkSync("nowhere", join(folder, "broken.xml"));
  expect(() => read("file.xml")).toThrow("link");
  expect(() => read("inside/a.xml")).toThrow("link");
  expect(() => read("outside/secret.xml")).toThrow("link");
  expect(() => read("broken.xml")).toThrow("link");
  expect(() => read("../secret.xml")).toThrow("outside the folder");
});

it("AC4 refuses a folder and a pipe without waiting", () => {
  execFileSync("mkfifo", [join(folder, "pipe.xml")]);
  expect(() => read("pipe.xml")).toThrow("not a normal file");
  expect(() => read("reports")).toThrow("not a normal file");
});
