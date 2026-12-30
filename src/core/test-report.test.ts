import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseJUnit, testReportSchema } from "./test-report.js";

const suite = (tests: string, counts = "") => `<testsuite ${counts}>${tests}</testsuite>`;

it("AC2 counts the tests of nested suites and gives one entry per test", () => {
  const report = parseJUnit(`<?xml version="1.0" encoding="UTF-8"?>
<!-- <testcase name="not a test"/> -->
<testsuites name="" tests="5" failures="1" errors="1" skipped="1">
  <testsuite name="outer" tests="5" failures="1" errors="1" skipped="1">
    <properties><property name="a" value="b"/></properties>
    <testcase name="AC1 shows the total" classname="x" time="0.1"></testcase>
    <testsuite name="inner" tests="4" failures="1" errors="1" skipped="1">
      <testcase name="AC1 AC10 &lt;b&gt; &#233;&#x1F600;"><failure message="a &lt; b"><![CDATA[</failure>]]></failure></testcase>
      <testcase name='says "hi"'><error/></testcase>
      <testsuite><testcase name="later"><skipped/></testcase></testsuite>
      <testcase name="last"><system-out>&lt;failure/&gt;</system-out></testcase>
    </testsuite>
  </testsuite>
</testsuites>
`);
  expect(report).toEqual({
    passed: 2,
    failed: 2,
    skipped: 1,
    tests: [
      { name: "AC1 shows the total", status: "passed", criteria: ["AC1"] },
      {
        ...{ name: "AC1 AC10 <b> é😀", status: "failed", criteria: ["AC1", "AC10"] },
        message: "a < b",
      },
      { name: 'says "hi"', status: "failed", criteria: [] },
      { name: "later", status: "skipped", criteria: [] },
      { name: "last", status: "passed", criteria: [] },
    ],
  });
  expect(testReportSchema.parse(report)).toEqual(report);
});

it("AC2 counts a test with more than one mark once, and the worst one wins", () => {
  const marks = "<skipped/><failure/><error/>";
  const report = parseJUnit(suite(`<testcase name="a">${marks}</testcase>`));
  expect(report).toMatchObject({ passed: 0, failed: 1, skipped: 0 });
});

it("AC4 does not count a test that only an attribute marks as not run", () => {
  const report = parseJUnit(suite('<testcase name="a" status="notrun" result="suppressed"/>'));
  expect(report).toMatchObject({ passed: 0, skipped: 1 });
});

/** As pytest 9.2 writes them. */
const pytest = (tests: string, counts: string) =>
  `<testsuites name="pytest tests">${suite(tests, `name="pytest" ${counts}`)}</testsuites>`;

it("AC1 of #45 reads pytest results where the total also counts subtests", () => {
  const tests = '<testcase name="test_AC1_subs"/><testcase name="test_AC4_plain"/>';
  const counts = 'errors="0" failures="0" skipped="0" tests="5"';
  expect(parseJUnit(pytest(tests, counts))).toMatchObject({ passed: 2, failed: 0, skipped: 0 });

  const failed =
    '<testcase name="test_AC2"><failure message="1 != 1"/><failure message="contains 1 failed subtest"/></testcase>';
  expect(parseJUnit(pytest(failed, 'errors="0" failures="2" tests="4"'))).toMatchObject({
    passed: 0,
    failed: 1,
  });
});

it("AC2 of #45 counts a pytest test that fails in teardown as failed", () => {
  const teardown = '<testcase name="test_AC3"><error message="failed on teardown"/></testcase>';
  for (const total of [1, 2]) {
    const report = parseJUnit(pytest(teardown, `errors="1" failures="0" tests="${total}"`));
    expect(report).toMatchObject({ passed: 0, failed: 1 });
  }
});

it.each([
  ["another tool", suite('<testcase name="a"/>', 'name="jest" tests="5"')],
  ["a failure that is not listed", pytest('<testcase name="a"/>', 'failures="1" tests="2"')],
  ["a skipped test that is not listed", pytest('<testcase name="a"/>', 'skipped="1" tests="2"')],
  [
    "one of two failures",
    pytest('<testcase name="a"><failure/></testcase>', 'failures="1" errors="1" tests="2"'),
  ],
])("AC3 of #45 still refuses fewer entries than the totals: %s", (_name, xml) => {
  expect(() => parseJUnit(xml)).toThrow("counts");
});

const passed = '<testcase name="a"/>';
const bomb = '<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]>';

it.each([
  ["an empty file", "", "empty"],
  ["text that is not XML", "all good", "outside"],
  ["another kind of XML", `<html>${passed}</html>`, "not a JUnit file"],
  ["a file that stops early", `<testsuites>${suite(passed)}`, "not complete"],
  ["a tag that stops early", "<testsuite><testcase name=", "not valid"],
  ["a comment that never ends", "<testsuite><!-- x", "in the middle"],
  ["tags in the wrong order", `<testsuites><testsuite>${passed}</testsuites>`, "do not match"],
  ["two files in one", suite(passed) + suite(passed), "not a JUnit file"],
  ["no tests", suite(""), "no tests"],
  ["a test without a name", suite("<testcase/>"), "no name"],
  ["a test inside a test", suite(`<testcase name="b">${passed}</testcase>`), "does not belong"],
  ["a definition of entities", bomb + suite('<testcase name="&b;"/>'), "DOCTYPE"],
  ["an entity nobody defined", suite('<testcase name="&b;"/>'), "entity"],
  ["a character that does not exist", suite('<testcase name="&#x110000;"/>'), "entity"],
  ["the same attribute twice", suite('<testcase name="a" name="b"/>'), "twice"],
  ["fewer tests than it says", suite(passed, 'tests="2"'), "counts"],
  ["fewer failures than it says", suite(passed, 'tests="1" failures="1"'), "counts"],
  ["fewer errors than it says", suite(passed, 'errors="1"'), "counts"],
  ["fewer skipped tests than it says", suite(passed, 'skipped="1"'), "counts"],
  ["a count that is not a number", suite(passed, 'tests="-1"'), "not a number"],
])("AC4 refuses %s", (_name, xml, reason) => {
  expect(() => parseJUnit(xml)).toThrow(reason);
});

it("AC4 reads a large hostile file in a short time", () => {
  const start = performance.now();
  const size = 2_000_000;
  for (const xml of [
    `${"<testsuite>".repeat(size / 10)}`,
    `<testsuite${" ".repeat(size)}`,
    `<testsuite ${"a".repeat(size)}`,
    `<testsuite${' a="'.repeat(size / 4)}`,
    `<testsuite>${"<!--".repeat(size / 4)}`,
  ]) {
    expect(() => parseJUnit(xml)).toThrow();
  }
  expect(performance.now() - start).toBeLessThan(5_000);
});

it("AC4 refuses a saved report with totals that do not match its tests", () => {
  const tests = [{ name: "a", status: "failed", criteria: [] }];
  const check = (totals: object) => testReportSchema.safeParse({ ...totals, tests }).success;
  expect(check({ passed: 0, failed: 1, skipped: 0 })).toBe(true);
  expect(check({ passed: 1, failed: 0, skipped: 0 })).toBe(false);
  expect(check({ passed: 1, failed: 1, skipped: 0 })).toBe(false);
});

it.each([
  ["the attribute", '<failure message="1 &lt; 2">at x.ts</failure>', "1 < 2"],
  ["the text without one", "<failure>1 &lt; 2 <![CDATA[<b> & c]]></failure>", "1 < 2 <b> & c"],
  ["the text when it is empty", '<error message=" ">boom</error>', "boom"],
  ["the first one", '<failure message="one"/><failure message="two"/>', "one"],
  ["a wrong entity as it is", "<failure>a &nbsp; b</failure>", "a &nbsp; b"],
  ["at most 1,000 characters", `<failure>${"x".repeat(5_000)}</failure>`, "x".repeat(1_000)],
  ["nothing", "<failure/>", undefined],
])("AC1 of #232 takes as the message of a failed test %s", (_name, failure, message) => {
  const report = parseJUnit(suite(`<testcase name="a">${failure}</testcase>`));
  expect(report.tests[0]?.message).toBe(message);
  expect(testReportSchema.parse(report)).toEqual(report);
});

it("AC1 of #232 gives no message of a test that did not fail", () => {
  const tests =
    '<testcase name="a"><skipped message="later">x</skipped></testcase><testcase name="b"><system-out>hi</system-out></testcase>';
  for (const test of parseJUnit(suite(tests)).tests) expect(test).not.toHaveProperty("message");
});

it("reads the tests of Node when also the last hook of the file failed", () => {
  // Node closes a file that it never opened, and has no name for it.
  const failed = (name: string) =>
    `<testcase name="${name}"><failure message="no table"/></testcase>`;
  const inside = `<undefined name="root">${failed("a.test.ts")}<!-- tests 2 --></undefined>`;
  const report = parseJUnit(`<testsuites>${failed("AC1 saves")}${inside}</testsuites>`);
  expect(report).toMatchObject({ passed: 0, failed: 2 });
  expect(report.tests[0]).toMatchObject({ name: "AC1 saves", message: "no table" });
  expect(() => parseJUnit(inside)).toThrow("This is not a JUnit file.");
  expect(() => parseJUnit(`<testsuites>${inside.slice(0, -5)}</testsuites>`)).toThrow();
});

it("reads what this Node writes when a test and the last hook fail", () => {
  const folder = mkdtempSync(join(tmpdir(), "forge-node-junit-"));
  try {
    const file = join(folder, "a.test.mjs");
    writeFileSync(
      file,
      `import { after, test } from "node:test";
let close;
after(() => close());
test("AC1 saves", () => { throw new Error('relation "x" does not exist'); });`,
    );
    const { NODE_OPTIONS: _, NODE_TEST_CONTEXT: __, ...env } = process.env;
    const args = ["--test", "--test-reporter=junit", file];
    const { stdout } = spawnSync(process.execPath, args, { encoding: "utf8", env });
    const { failed, tests } = parseJUnit(stdout);
    expect(failed).toBeGreaterThan(0);
    expect(tests[0]).toMatchObject({ name: "AC1 saves", status: "failed", criteria: ["AC1"] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
