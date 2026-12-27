import { expect, it } from "vitest";
import type { AutopilotRun } from "./autopilot.js";
import { budgetOfMonth, costSince, monthOf } from "./budget.js";

const run = (startedAt: string, usd?: number, attempts = 1): AutopilotRun => ({
  ...{ startedAt, attempts, ended: true, good: true },
  costs: usd === undefined ? [] : [{ run: 1, attempt: 1, usd, whole: true }],
});
const MARCH = Date.parse("2026-03-01T00:00:00Z");

it("AC1 of #217 counts from the first day of the month", () => {
  expect(monthOf(Date.parse("2026-03-31T23:59:59Z"))).toBe(MARCH);
  const runs = [run("2026-02-28T23:59:00Z", 50), run("2026-03-01T00:00:00Z", 1.5)];
  expect(costSince(runs, MARCH)).toEqual({ usd: 1.5, whole: true });
});

it("AC1 of #217 says at least when an attempt did not say its cost", () => {
  const cost = costSince([run("2026-03-02T00:00:00Z", 3, 2), run("2026-03-03T00:00:00Z")], MARCH);
  expect(budgetOfMonth("Shop", 10, cost)).toEqual({
    ...{ group: "Shop", limit: "$10.00", spent: "at least $3.00", left: "at most $7.00" },
    ...{ part: 0.3, state: "fine" },
  });
});

it.each([
  [0, "fine", "nothing", "about $10.00"],
  [7.99, "fine", "about $7.99", "about $2.01"],
  [8, "nearly", "about $8.00", "about $2.00"],
  [10, "spent", "about $10.00", "nothing"],
  [12, "spent", "about $12.00", "nothing"],
])("AC2 AC3 of #217 calls a budget of $10 after $%s %s", (usd, state, spent, left) => {
  expect(budgetOfMonth("Shop", 10, { usd, whole: true })).toMatchObject({ state, spent, left });
});
