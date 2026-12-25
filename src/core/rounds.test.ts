import { expect, it } from "vitest";
import type { Review } from "./review.js";
import { budgetOf, findingsOf, nextRound, roundSchema, shareOf } from "./rounds.js";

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
  expect(roundSchema.parse(second)).toEqual(second);
  const left = second?.left ?? 0;
  expect(nextRound({ budget: 10, left, costs: [cost(3), cost(2)], findings })?.left).toBe(1);
  expect(nextRound({ budget: 10, left, costs: [cost(3), cost(2.5)], findings })).toBeUndefined();
});

it("AC3 starts no round when a cost is unknown, or when nothing is open", () => {
  const all = { budget: 10, left: 10 };
  expect(nextRound({ ...all, costs: [cost(1, false)], findings: ["x"] })).toBeUndefined();
  expect(nextRound({ ...all, costs: [cost(1)], findings: [] })).toBeUndefined();
});
