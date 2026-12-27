import { expect, it } from "vitest";
import { costBySetup } from "./history.js";
import type { RunRecord } from "./run-record.js";

const record = (change: Partial<RunRecord>): RunRecord => ({
  ...{ run: 1, attempt: 1, round: 1, job: "implement", status: "ok", usd: 0.1, whole: true },
  used: { runtime: "claude-code", model: "a", effort: null, tokens: null },
  ...{ ms: null, proven: null, criteria: null },
  ...change,
});
const cost = (run: number, usd: number, whole = true) => ({ run, attempt: 1, usd, whole });

it("AC3 of #213 counts the cost of a run from before the records, with an unknown model", () => {
  expect(costBySetup({ costs: [cost(1, 0.42)], records: [] })).toEqual([
    { runtime: null, model: null, usd: 0.42, whole: true },
  ]);
});

it("AC3 of #213 adds up each model, and counts no run twice", () => {
  const b = { runtime: "copilot", model: "b", effort: null, tokens: null } as const;
  const records = [
    record({}),
    record({ round: 2, usd: 0.2 }),
    record({ job: "review", used: b, usd: 0, whole: false }),
    record({ run: 2, used: null, usd: 0, whole: false }),
  ];
  const costs = [cost(1, 0.3, false), cost(2, 0, false), cost(3, 1)];
  expect(costBySetup({ costs, records })).toEqual([
    { runtime: "claude-code", model: "a", usd: 0.3, whole: true },
    { runtime: "copilot", model: "b", usd: 0, whole: false },
    { runtime: null, model: null, usd: 1, whole: false },
  ]);
});
