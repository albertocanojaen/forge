import {
  chmodSync,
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
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { JUNIT_LIMITS, readJUnitFiles, removeJUnitFiles } from "./junit-files.js";

let root: string;
let checkout: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-junit-test-"));
  checkout = join(root, "checkout");
  mkdirSync(checkout);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const xml = (name: string, inside = "") =>
  `<testsuites><testcase name="${name}">${inside}</testcase></testsuites>`;
const write = (path: string, text = xml(path)) => {
  mkdirSync(dirname(join(checkout, path)), { recursive: true });
  writeFileSync(join(checkout, path), text);
};
const link = (target: string, path: string) => {
  mkdirSync(dirname(join(checkout, path)), { recursive: true });
  symlinkSync(target, join(checkout, path));
};
const PATTERN = "{apps,packages}/*/reports/junit.xml";
const read = (junit: string | string[] = PATTERN, limits = {}, since = 0) =>
  readJUnitFiles({ checkout, junit, since, expected: [], limits: { ...JUNIT_LIMITS, ...limits } })
    .report;
const names = (junit?: string | string[]) => read(junit)?.tests.map(({ name }) => name);

it.each([
  ["a pattern", PATTERN],
  ["a list", ["packages/a/reports/junit.xml", "./packages/a/reports/junit.xml", "apps/*/*/*.xml"]],
])("AC1 reads all files of %s as one report, each one once", (_name, junit) => {
  write("apps/web/reports/junit.xml", xml("AC1 web", "<failure/>"));
  write("packages/a/reports/junit.xml", xml("AC1 a"));
  expect(read(junit)).toEqual({
    passed: 1,
    failed: 1,
    skipped: 0,
    tests: [
      { name: "AC1 web", status: "failed", criteria: ["AC1"] },
      { name: "AC1 a", status: "passed", criteria: ["AC1"] },
    ],
  });
});

it("AC1 leaves out hidden folders, installed packages and folders without a report", () => {
  for (const name of ["a", ".b", "node_modules"]) write(`packages/${name}/reports/junit.xml`);
  write("packages/README.md");
  mkdirSync(join(checkout, "packages/empty"));
  link("../packages/README.md", "packages/file-link");
  link("nowhere", "packages/broken-link");
  link("empty", "packages/folder-link");
  expect(names()).toEqual(["packages/a/reports/junit.xml"]);
});

it.each([
  ["broken", () => write("packages/b/reports/junit.xml", "<testsuites>"), "not complete"],
  ["a link", () => link("../../a/reports/junit.xml", "packages/b/reports/junit.xml"), "link"],
  ["behind a link", () => link("a", "packages/b"), "link in it"],
  ["a folder", () => write("packages/b/reports/junit.xml/x"), "not a normal file"],
])("AC2 refuses all files when one is %s", (_name, plant, reason) => {
  write("packages/a/reports/junit.xml");
  plant();
  expect(() => read()).toThrow(reason);
  expect(() => read()).toThrow("packages/b");
  // Also with a "*" after the link.
  expect(() => read("packages/*/reports/*.xml")).toThrow(reason);
});

it("AC2 limits the size of all files together, their number and the search", () => {
  write("packages/a/reports/junit.xml");
  write("packages/b/reports/junit.xml");
  const { length } = xml("packages/a/reports/junit.xml");
  expect(read(PATTERN, { bytes: 2 * length })?.passed).toBe(2);
  expect(() => read(PATTERN, { bytes: 2 * length - 1 })).toThrow("larger than");
  expect(() => read(PATTERN, { files: 1 })).toThrow("More than 1 files");
  expect(() => read(PATTERN, { entries: 1 })).toThrow("more than 1 entries");
});

it("AC2 refuses a file that is older than the tests", () => {
  write("packages/a/reports/junit.xml");
  expect(() => read(PATTERN, {}, Date.now() + 1_000)).toThrow("older than the tests");
});

it("AC2 removes the old reports and nothing else", () => {
  const old = ["apps/web/reports/junit.xml", "packages/a/reports/junit.xml"];
  const kept = ["packages/a/reports/other.xml", "packages/node_modules/reports/junit.xml"];
  for (const path of [...old, ...kept]) write(path);
  write("packages/dir/reports/junit.xml/x");
  mkdirSync(join(root, "outside/reports"), { recursive: true });
  writeFileSync(join(root, "outside/reports/junit.xml"), "keep");
  link("../../outside", "packages/z");
  link("../../../../outside/reports/junit.xml", "packages/linked/reports/junit.xml");

  removeJUnitFiles({ checkout, junit: [PATTERN, "../outside/reports/junit.xml"] });
  for (const path of old) expect(existsSync(join(checkout, path))).toBe(false);
  for (const path of kept) expect(existsSync(join(checkout, path))).toBe(true);
  expect(existsSync(join(checkout, "packages/dir/reports/junit.xml/x"))).toBe(true);
  expect(readFileSync(join(root, "outside/reports/junit.xml"), "utf8")).toBe("keep");
});

it("AC2 takes the characters of a name as they are, so it never removes another file", () => {
  for (const name of ["a.xml", "fooxxml", "a+(b).xml"]) write(`out/${name}`);
  expect(names("out/*+(b).xml")).toEqual(["out/a+(b).xml"]);
  removeJUnitFiles({ checkout, junit: "out/*.xml" });
  expect(readdirSync(join(checkout, "out"))).toEqual(["fooxxml"]);
});

it("AC2 refuses to look for files behind a link, also when there are none", () => {
  mkdirSync(join(root, "outside"));
  link("../outside", "apps");
  expect(() => read("apps/*.xml")).toThrow("link in it");
});

it("AC2 refuses all files when a folder cannot be searched", () => {
  write("packages/a/reports/junit.xml");
  write("packages/b/reports/junit.xml");
  chmodSync(join(checkout, "packages/b"), 0o600);
  try {
    expect(() => read("packages/*/reports/*.xml")).toThrow("EACCES");
  } finally {
    chmodSync(join(checkout, "packages/b"), 0o700);
  }
});

it("AC3 gives nothing when no file matches", () => {
  expect(read()).toBeUndefined();
  write("packages/a/package.json");
  expect(read()).toBeUndefined();
  expect(read(["a.xml", "b/c.xml"])).toBeUndefined();
});

it("AC2 names a package that the tests made without a report", () => {
  write("packages/a/junit.xml");
  const junit = "packages/*/junit.xml";
  const expected = removeJUnitFiles({ checkout, junit });
  write("packages/a/junit.xml");
  mkdirSync(join(checkout, "packages/new"));
  const files = readJUnitFiles({ checkout, junit, since: 0, expected });
  expect(files.missing).toEqual(["packages/new/junit.xml"]);
});

it("AC2 cannot tell if all files are there when the search before the tests failed", () => {
  write("packages/a/junit.xml");
  mkdirSync(join(checkout, "packages/b"));
  const junit = "packages/*/junit.xml";
  const expected = removeJUnitFiles({ checkout, junit, limits: { ...JUNIT_LIMITS, files: 1 } });
  expect(expected).toEqual([]);
  const files = readJUnitFiles({ checkout, junit, since: 0, expected });
  expect(files.unclear).toContain("packages/a/junit.xml");
});
