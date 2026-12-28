import { describe, expect, it } from "vitest";
import type { AgentRun } from "./agent-run.js";
import { addCosts } from "./cost.js";
import {
  advance,
  type ExecutionState,
  isOver,
  newExecution,
  parseExecution,
  recordOf,
  stateOf,
  storyDigest,
} from "./execution.js";
import { readRecords, recordSchema, type Used, writeRecords } from "./run-record.js";
import { parseWorkItem } from "./work-item.js";

const baseSha = "a".repeat(40);
const workItem = parseWorkItem({
  ...{ issue: 9, title: "Add a cart", baseSha },
  body: "## Acceptance criteria\n\n- AC1: It works.\n- AC2: It is fast.",
});
const first = newExecution({
  ...{ repository: "o/r", mode: "local", runtime: "claude-code", run: 77, workItem },
});
const at = "2026-12-28T10:00:00.000Z";
const went = (...states: ExecutionState[]) =>
  states.reduce((one, to, i) => advance(one, { id: `e${i}`, to, at }), first);

it("AC1 of #219 keeps which story, commit, place and attempt a run belongs to", () => {
  const read = parseExecution(JSON.parse(JSON.stringify(went("implementing"))));
  expect(read).toEqual({
    ...{ version: 1, repository: "o/r", issue: 9, digest: storyDigest(workItem), baseSha },
    ...{ mode: "local", runtime: "claude-code", run: 77, attempt: 1, round: 1 },
    events: [{ id: "e0", to: "implementing", at }],
  });
  // One other letter in any part that the agent reads.
  for (const change of [
    { title: "Add a card" },
    { story: "x" },
    { criteria: workItem.criteria.slice(1) },
    { readFirst: "x" },
    { outOfScope: "x" },
  ]) {
    expect(storyDigest({ ...workItem, ...change })).not.toBe(storyDigest(workItem));
  }
  // The commit has its own place in the record.
  expect(storyDigest({ ...workItem, baseSha: "b".repeat(40) })).toBe(storyDigest(workItem));
});

describe("AC2 of #219 rejects with what to do next", () => {
  it.each<[string, unknown, RegExp]>([
    [
      "an unknown version",
      { ...first, version: 2 },
      /format 2, and this one reads 1.*Update Forge/,
    ],
    ["a missing part", { ...first, digest: undefined }, /damaged: digest. Start the story again/],
    ["something else", "text", /damaged: \(all\)/],
    [
      "events that cannot follow each other",
      { ...first, events: [...went("cancelled").events, { id: "x", to: "published", at }] },
      /is "cancelled", so it cannot become "published". Start the story again/,
    ],
    ["a round that did not happen", { ...first, round: 2 }, /does not fit its events/],
    [
      "the same event twice",
      { ...first, events: [0, 1].flatMap(() => went("implementing").events) },
      /does not fit its events/,
    ],
  ])("%s", (_name, value, message) => expect(() => parseExecution(value)).toThrow(message));

  it("a published run that was cancelled", () => {
    expect(() => advance(went("cancelled"), { id: "x", to: "published", at })).toThrow(
      /cannot become "published"/,
    );
    // Nothing gets out without a check and a test.
    expect(() => advance(went("implementing"), { id: "x", to: "publishing", at })).toThrow();
  });

  it("a fourth round", () => {
    const round = ["implementing", "candidate", "verifying", "verified"] as const;
    const third = went(...round, ...round, ...round);
    expect(third.round).toBe(3);
    expect(parseExecution(third)).toEqual(third);
    expect(() => advance(third, { id: "x", to: "implementing", at })).toThrow(/had its 3 rounds/);
  });
});

it("AC3 of #219 an event that arrives again changes nothing, also later", () => {
  const states = ["implementing", "candidate", "verifying", "verified", "implementing"] as const;
  const run = went(...states);
  expect(stateOf(run)).toBe("implementing");
  for (const event of run.events) {
    expect(advance(run, { ...event, at: "2026-12-29T00:00:00.000Z" })).toBe(run);
  }
  const end = went("cancelled");
  expect(end.events.reduce(advance, end)).toBe(end);
  expect([isOver(end), isOver(run)]).toEqual([true, false]);
  expect(() => advance(run, { id: "e0", to: "failed", at })).toThrow(/said "implementing" before/);
});

it("AC4 of #219 a local attempt has the record of CI, where unknown is null and never 0", () => {
  const used: Used = {
    ...{ runtime: "claude-code" as const, model: "claude-sonnet-5-6", effort: "high" },
    tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  };
  const work: AgentRun = { status: "ok", summary: "x", costUsd: 0.2, durationMs: 5_000, used };
  const known = recordOf(first, work, { proven: 1, criteria: 2 });
  expect(known).toEqual({
    ...{ run: 77, attempt: 1, round: 1, job: "implement", used, status: "ok" },
    ...{ usd: 0.2, whole: true, ms: 5_000, proven: 1, criteria: 2 },
  });
  const cut = recordOf(first, { ...work, costIncomplete: true }, { proven: 1, criteria: 2 });
  expect(cut).toMatchObject({ usd: 0.2, whole: false });
  const unknown = recordOf({ ...first, round: 2 }, undefined, { proven: null, criteria: 2 });
  expect(unknown).toEqual({
    ...{ run: 77, attempt: 1, round: 2, job: "implement", used: null, status: null },
    ...{ usd: null, whole: false, ms: null, proven: null, criteria: 2 },
  });
  // The same reader takes it, and an unknown cost stays unknown in a sum.
  const text = `${writeRecords([known, unknown])}\n\n<!-- forge:costs [] -->`;
  expect(readRecords(text)).toEqual([known, unknown]);
  expect(addCosts([known, unknown])).toEqual({ usd: 0.2, whole: false });
  expect(recordSchema.safeParse({ ...unknown, whole: true }).success).toBe(false);
});
