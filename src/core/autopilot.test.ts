import { expect, it } from "vitest";
import { type AutopilotRun, dollarsIn, failedTwice, spentIn } from "./autopilot.js";

const now = Date.parse("2026-03-02T12:00:00Z");
const run = (startedAt: string, change: Partial<AutopilotRun> = {}): AutopilotRun => ({
  ...{ startedAt, attempts: 1, ended: true, good: true, ...change },
});

it("AC2 AC4 of #73 count the last 24 hours, with the full limit for an unknown cost", () => {
  const runs = [
    run("2026-03-01T11:59:00Z", { cost: 100 }),
    run("2026-03-01T12:01:00Z", { cost: 0.5 }),
    run("2026-03-02T01:00:00Z"),
    // Only the cost of its last attempt is known.
    run("2026-03-02T02:00:00Z", { cost: 1, attempts: 3 }),
  ];
  expect(spentIn(runs, 5, now)).toBe(0.5 + 5 + 1 + 10);
  expect(["about $0.42", "about $3", "unknown", "$1", "about $1 x"].map(dollarsIn)).toEqual([
    ...[0.42, 3, undefined, undefined, undefined],
  ]);
});

it("AC3 of #73 finds two failed runs in a row since a person started it", () => {
  const since = "2026-03-02T00:00:00Z";
  const at = (hour: number, good: boolean, ended = true) =>
    run(`2026-03-02T0${hour}:00:00Z`, { good, ended });
  expect(failedTwice([at(2, false), at(1, false)], since)).toBe(true);
  // A later good run of a person does not start it again.
  expect(failedTwice([at(1, false), at(2, false), at(3, true)], since)).toBe(true);
  expect(failedTwice([at(1, false), at(2, true), at(3, false)], since)).toBe(false);
  expect(failedTwice([at(1, false), at(2, false, false)], since)).toBe(false);
  expect(failedTwice([run("2026-03-01T23:00:00Z", { good: false }), at(1, false)], since)).toBe(
    false,
  );
});
