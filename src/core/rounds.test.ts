import { expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { cleanMessage } from "./failure.js";
import type { Review } from "./review.js";
import { budgetOf, dollarsOf, findingsOf, nextRound, roundSchema, shareOf } from "./rounds.js";

const test = (name: string, status: "passed" | "failed") => ({ name, status, criteria: [] });
const review: Review = {
  result: {
    verdicts: [
      { id: "AC1", verdict: "accepted", reason: "Fine" },
      { id: "AC2", verdict: "not_accepted", reason: "It checks nothing" },
    ],
  },
  costUsd: 1,
};
const cost = (usd: number, whole = true) => ({ usd, whole });

it("AC1 gives only the failed tests and the criteria that were not accepted", () => {
  const tests = [test("AC1 total", "passed"), test("AC2 empty", "failed")];
  const results = { report: { passed: 1, failed: 1, skipped: 0, tests } };
  expect(findingsOf(results, review)).toEqual([
    "This test failed: AC2 empty",
    "The reviewer did not accept AC2: It checks nothing",
  ]);
  expect(findingsOf({ problem: "bad_results" }, undefined)).toEqual([]);
});

it("AC3 shares one budget, and gives the first round what a run could cost before", () => {
  expect([shareOf(budgetOf(5, true), true), shareOf(budgetOf(5, false), false)]).toEqual([5, 5]);
  const findings = ["This test failed: x"];
  const second = nextRound({ budget: 10, left: 10, costs: [cost(3), cost(1)], findings });
  expect(second).toEqual({ left: 6, findings });
  const { left } = roundSchema.parse(second);
  expect(nextRound({ budget: 10, left, costs: [cost(3), cost(2)], findings })).toEqual({
    ...{ left: 1, findings },
  });
  expect(nextRound({ budget: 10, left, costs: [cost(3), cost(2.5)], findings })).toBeUndefined();
});

it("AC3 starts no round when a cost is unknown, or when nothing is open", () => {
  const all = { budget: 10, left: 10 };
  expect(nextRound({ ...all, costs: [cost(1, false)], findings: ["x"] })).toBeUndefined();
  expect(nextRound({ ...all, costs: [cost(1)], findings: [] })).toBeUndefined();
});

it("AC2 AC3 AC4 of #231 starts a stronger round only for open points, and with enough money", () => {
  const judge = (spent: number, stronger: boolean, findings = ["x"], whole = true) =>
    nextRound({ budget: 10, left: 10, costs: [cost(spent, whole)], findings, stronger });
  expect(judge(5, true)).toEqual({ left: 5, findings: ["x"] });
  expect(judge(5.1, true)).toBe("too_little");
  expect(judge(5.1, false)).toMatchObject({ findings: ["x"] });
  expect(judge(9.5, false)).toBeUndefined();
  expect(judge(1, true, [])).toBeUndefined();
  expect(judge(9, true, [])).toBeUndefined();
  expect(judge(9, true, ["x"], false)).toBeUndefined();
});

it("AC1 AC3 of #232 says why each test failed, and the same message only once", () => {
  const failed = (name: string, message?: string) => ({
    ...test(name, "failed"),
    ...(message && { message }),
  });
  const of = (tests: ReturnType<typeof failed>[], clean?: typeof cleanMessage) =>
    findingsOf(
      { report: { passed: 0, failed: tests.length, skipped: 0, tests } },
      undefined,
      clean,
    );
  const tests = [failed("a", "no database"), failed("b", "1 != 2"), failed("c", "no database")];
  tests.push(failed("d"), failed("e"));
  expect(of(tests, cleanMessage)).toEqual([
    "These 2 tests failed and said the same: no database\n- a\n- c",
    "This test failed: b\nIt said: 1 != 2",
    "This test failed: d",
    "This test failed: e",
  ]);
  // The proof has only the names, as before.
  expect(of(tests)).toHaveLength(5);
  expect(JSON.stringify(of(tests))).not.toContain("database");

  const many = Array.from({ length: 300 }, (_, i) => failed(`AC1 a test ${i}`, "x".repeat(1_000)));
  const [one = "", ...rest] = of(many, cleanMessage);
  expect(rest).toEqual([]);
  expect(one).toContain("- AC1 a test 299");
  const huge = of(
    many.map((_, i) => failed(`${i}`.padEnd(400, "n"), "x".repeat(1_000))),
    cleanMessage,
  );
  expect(huge[0]).toMatch(/- and \d+ more$/);
  expect(roundSchema.safeParse({ left: 1, findings: huge }).success).toBe(true);
});

it("AC2 of #288 gives the next round each command that failed, with what it said", () => {
  const checks = [
    { command: "npm run lint", status: "passed" as const },
    { command: "npm run build", status: "failed" as const, message: "Cannot find node:crypto" },
    { command: "npm run e2e", status: "unfinished" as const },
  ];
  const report = { passed: 1, failed: 0, skipped: 0, tests: [test("AC1 a", "passed")] };
  const said = "This command failed: npm run build\nIts output ends with: Cannot find node:crypto";
  expect(findingsOf({ report, checks }, undefined, cleanMessage)).toEqual([said]);
  expect(findingsOf({ problem: "no_junit", checks }, undefined)).toEqual([
    "This command failed: npm run build",
  ]);
});

it("gives the next round the output of tests whose results cannot be read", () => {
  const results = { problem: "bad_junit" as const, message: "no table" };
  expect(findingsOf(results, undefined, (text) => text)).toEqual([
    "The test command failed, and its results cannot be read. Its output ends with: no table",
  ]);
  expect(findingsOf({ problem: "bad_junit" }, undefined, (text) => text)).toEqual([]);
});

it("AC4 of #361 gives the next round the reason that a package cannot be installed", () => {
  const results = { problem: "install_failed" as const, message: "shrap: 404" };
  expect(findingsOf(results, undefined, (text) => text)).toEqual([
    "The install command failed, so no test ran. Its output ends with: shrap: 404",
  ]);
});

it("AC2 AC4 of #415 has a limit in dollars for Claude Code and Copilot, and none for the others", () => {
  const of = (agent: string) => dollarsOf(parseConfig(`agent: ${agent}\n`).agent);
  expect(of("{ max_usd: 2 }")).toBe(2);
  expect(of("{ runtime: copilot, max_credits: 250 }")).toBe(2.5);
  expect(of("{ runtime: codex }")).toBeUndefined();
  expect(of("{ runtime: opencode, model: a/b }")).toBeUndefined();
});

it("AC1 of #415 gives a round each error of a long output, and not only its end", () => {
  const errors = Array.from(
    { length: 11 },
    (_, i) => `src/file${i}.ts:1:1 lint\n\n  × Sort ${i}.\n`,
  );
  const message = ["$ biome check", ...errors, "Found 11 errors."].join("\n");
  const checks = [{ command: "pnpm lint", status: "failed" as const, message }];
  const report = { passed: 1, failed: 0, skipped: 0, tests: [test("AC1 a", "passed")] };
  const [said = ""] = findingsOf({ report, checks }, undefined, cleanMessage);
  for (const i of errors.keys()) expect(said).toContain(`src/file${i}.ts:1:1 lint\n  × Sort ${i}.`);
});
