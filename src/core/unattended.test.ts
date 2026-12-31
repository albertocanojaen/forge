import { expect, it } from "vitest";
import type { ExecutionState } from "./execution.js";
import { failedTwiceHere, type PaidRun, spentToday } from "./unattended.js";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const HOUR = 3_600_000;
const paid = (
  hoursAgo: number,
  state: ExecutionState,
  { spent = 1, whole = true, isUnproven = false, last = hoursAgo } = {},
): PaidRun => ({
  budget: { limit: 3, spent, whole },
  isUnproven,
  execution: {
    ...{ version: 1, repository: "o/r", issue: 1, digest: "a".repeat(64), baseSha: "b".repeat(40) },
    ...{ mode: "local", runtime: "claude-code", attempt: 1, round: 1 },
    run: NOW - hoursAgo * HOUR,
    events: [
      { id: "1", to: "implementing", at: new Date(NOW - hoursAgo * HOUR).toISOString() },
      { id: "2", to: state, at: new Date(NOW - last * HOUR).toISOString() },
    ],
  },
});

it("AC2 of #262 a day counts what is known, and the full limit when it is not", () => {
  expect(spentToday([paid(1, "verified"), paid(30, "verified")], NOW)).toBe(1);
  expect(spentToday([paid(1, "interrupted", { spent: 0.2, whole: false })], NOW)).toBe(3);
  // A new round today of an old run costs money today.
  expect(spentToday([paid(30, "verified", { last: 2 })], NOW)).toBe(1);
  const waiting = paid(1, "implementing");
  waiting.execution.events = [];
  expect(spentToday([waiting], NOW)).toBe(0);
});

it("AC2 of #262 two bad ends one after the other stop it, and a good one between them does not", () => {
  const since = new Date(NOW - 10 * HOUR).toISOString();
  const twice = (...runs: PaidRun[]) => failedTwiceHere(runs, since);
  expect(twice(paid(2, "failed"), paid(1, "interrupted"))).toBe(true);
  expect(twice(paid(2, "failed"), paid(1, "verified", { isUnproven: true }))).toBe(true);
  expect(twice(paid(3, "failed"), paid(2, "verified"), paid(1, "failed"))).toBe(false);
  // What a person ended says nothing, and what was before the start does not count.
  expect(twice(paid(3, "failed"), paid(2, "cancelled"), paid(1, "failed"))).toBe(true);
  expect(twice(paid(12, "failed"), paid(1, "failed"))).toBe(false);
  // AC9 of #400: a question is no failure, and hides none.
  const asked = (hoursAgo: number) => ({ ...paid(hoursAgo, "failed"), asked: true });
  expect(twice(asked(3), asked(2), asked(1))).toBe(false);
  expect(twice(paid(3, "failed"), asked(2), paid(1, "failed"))).toBe(true);
});
