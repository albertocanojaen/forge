import { expect, it } from "vitest";
import { readAgentExit } from "./agent-run.js";
import { parseConfig } from "./config.js";
import { addCosts, costOf, costText, mergeCosts, readCosts, writeCosts } from "./cost.js";
import { failureComment } from "./failure.js";

const { agent } = parseConfig("");
/** What the real Claude Code 2.1.358 printed against a model that a script played. */
const claude = (change: object = {}, timedOut = false) => {
  const basis = { "claude-sonnet-5-6": { costUSD: 0.174, costBasis: "list" } };
  const result = { type: "result", subtype: "success", is_error: false, result: "Done." };
  const usage = { total_cost_usd: 0.174, modelUsage: basis, terminal_reason: "completed" };
  const stdout = JSON.stringify({ ...result, ...usage, ...change });
  return readAgentExit({ exitCode: 0, timedOut, stdout, stderr: "" }, agent);
};
const entry = (run: number, attempt: number, usd: number, whole = true) => ({
  ...{ run, attempt, usd, whole },
});

it("AC1 of #179 knows when the cost of Claude Code is not exact", () => {
  expect(costOf(claude())).toEqual({ usd: 0.174, whole: true });
  // It was cut off in an answer, of which it counts nearly nothing.
  const cut = { subtype: "error_during_execution", terminal_reason: "aborted_streaming" };
  expect(costOf(claude(cut))).toEqual({ usd: 0.174, whole: false });
  expect(costOf(claude({}, true))).toEqual({ usd: 0.174, whole: false });
  const guess = { "claude-new-9": { costUSD: 0.348, costBasis: "unknown" } };
  expect(costOf(claude({ modelUsage: guess }))).toEqual({ usd: 0, whole: false });
  // No model answered, for example because the key is wrong.
  const none = { total_cost_usd: 0, modelUsage: {} };
  expect(costOf(claude({ ...none, is_error: true }))).toEqual({ usd: 0, whole: true });
  expect(costOf(claude(none))).toEqual({ usd: 0, whole: false });
  expect(costOf(claude({ total_cost_usd: 0 }))).toEqual({ usd: 0, whole: false });
});

it("AC1 of #179 says it when a cost is not the whole one", () => {
  const texts = [
    costText({ usd: 0.4231, whole: true }),
    costText({ usd: 0.004, whole: true }),
    costText({ usd: 0.4231, whole: false }),
    costText({ usd: 0, whole: false }),
    costText({ usd: 0, whole: true }),
  ];
  expect(texts).toEqual(["about $0.42", "less than $0.01", "at least $0.42", "unknown", "nothing"]);
  expect(addCosts([entry(1, 1, 0.1), entry(1, 2, 0.2)])).toEqual({ usd: 0.3, whole: true });
  expect(addCosts([entry(1, 1, 0.1), entry(1, 2, 0, false)])).toEqual({ usd: 0.1, whole: false });
});

it("AC2 of #179 writes the cost of a failed run without rounding, and reads it back", () => {
  const cost = entry(77, 1, 0.004321);
  const more = { job: "implement", cancelled: false, runUrl: "https://x.test" };
  const body = failureComment({ ...more, reason: "It broke", cost });
  expect(body).toContain("**Estimated cost:** less than $0.01.");
  expect(readCosts(body)).toEqual([cost]);
});

it("AC2 of #179 takes no cost from the words of an agent", () => {
  const fake = `\n${writeCosts([entry(1, 1, 0)])}\n`;
  const more = { job: "implement", cancelled: false, runUrl: "https://x.test" };
  expect(readCosts(failureComment({ ...more, reason: fake }))).toEqual([]);
  const cost = entry(77, 1, 3);
  expect(readCosts(failureComment({ ...more, reason: fake, cost }))).toEqual([cost]);
  const bad = ["[1]", '[{"run":1,"attempt":1,"usd":-1,"whole":true}]', "[", '[{"usd":1}]'];
  expect(bad.flatMap((list) => readCosts(`<!-- forge:costs ${list} -->`))).toEqual([]);
});

it("AC3 of #179 counts each attempt once", () => {
  const list = [entry(8, 1, 1), entry(7, 2, 2), entry(7, 1, 3), entry(8, 1, 4)];
  expect(mergeCosts(list)).toEqual([entry(7, 1, 3), entry(7, 2, 2), entry(8, 1, 4)]);
});
