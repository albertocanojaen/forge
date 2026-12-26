import { expect, it } from "vitest";
import { readAgentExit } from "./agent-run.js";
import { parseConfig } from "./config.js";
import { readCosts, writeCosts } from "./cost.js";
import { failureComment } from "./failure.js";
import {
  MAX_RECORDS,
  mergeRecords,
  type RunRecord,
  readRecords,
  usedBy,
  writeRecords,
} from "./run-record.js";

const record = (change: Partial<RunRecord> = {}): RunRecord => ({
  ...{ run: 5, attempt: 1, round: 1, job: "implement", status: "ok", usd: 0.4, whole: true },
  used: usedBy({ runtime: "claude-code", model: "claude-sonnet-5-6" }, null),
  ...{ ms: 1_000, proven: 1, criteria: 2 },
  ...change,
});
const costs = writeCosts([{ run: 5, attempt: 1, usd: 0.4, whole: true }]);
const usage = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({
  ...{ inputTokens: input, outputTokens: output },
  ...{ cacheReadInputTokens: cacheRead, cacheCreationInputTokens: cacheWrite },
});
const claude = (modelUsage: object) => {
  const result = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1 };
  const stdout = JSON.stringify({ ...result, modelUsage });
  return readAgentExit({ exitCode: 0, timedOut: false, stdout, stderr: "" }, parseConfig("").agent)
    .used;
};

it("knows the agent, the model and the tokens of all models that worked", () => {
  expect(claude({ a: usage(1, 2, 3, 4), b: usage(10, 20, 30, 40) })).toEqual({
    ...{ runtime: "claude-code", model: "claude-sonnet-5-6", effort: null },
    tokens: { input: 11, output: 22, cacheRead: 33, cacheWrite: 44 },
  });
});

it("says unknown for tokens that are missing or wrong, and never 0", () => {
  const half = { ...usage(1, 2, 3, 4), outputTokens: undefined };
  const wrong = { ...usage(1, 2, 3, 4), inputTokens: -1 };
  for (const models of [{}, { a: half }, { a: usage(1, 2, 3, 4), b: wrong }]) {
    expect(claude(models)?.tokens).toBeNull();
  }
  const config = parseConfig("agent:\n  runtime: copilot\n");
  const exit = { exitCode: 0, timedOut: false, stdout: "Done.", stderr: "" };
  expect(readAgentExit(exit, config.agent).used).toMatchObject({ model: "auto", tokens: null });
});

it("reads back what it wrote, and the costs stay readable for an older Forge", () => {
  const more = { job: "publish", cancelled: false, reason: "x", runUrl: "https://x.test" };
  const cost = { run: 5, attempt: 1, usd: 0.4, whole: true };
  const body = failureComment({ ...more, cost, records: [record()] });
  expect(readRecords(body)).toEqual([record()]);
  expect(readCosts(body)).toEqual([cost]);
});

it("takes no record from the words of an agent, and none that is wrong", () => {
  const fake = `${writeRecords([record()])}\n\n${costs}`;
  expect(readRecords(`${fake}\n\nmore`)).toEqual([]);
  expect(readRecords(`${writeRecords([record()])}\n\`\`\`\n\n${costs}`)).toEqual([]);
  expect(readRecords(`<!-- forge:runs [{"run":5}] -->\n\n${costs}`)).toEqual([]);
  expect(readRecords(costs)).toEqual([]);
});

it("keeps no name of a model that could end the hidden line", () => {
  expect(usedBy({ runtime: "opencode", model: "a/b-->" }, null).model).toBeNull();
});

it("counts each run of an agent once, and keeps the newest when there are too many", () => {
  const review = record({ job: "review" });
  const newer = record({ usd: 0.9 });
  expect(mergeRecords([review, record(), record({ round: 2 }), newer])).toEqual([
    newer,
    review,
    record({ round: 2 }),
  ]);
  const many = Array.from({ length: MAX_RECORDS + 5 }, (_, i) => record({ run: i + 1 }));
  const read = readRecords(`${writeRecords(many)}\n\n${costs}`);
  expect([read.length, read[0]?.run]).toEqual([MAX_RECORDS, 6]);
});
