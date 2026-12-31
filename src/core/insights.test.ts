import { expect, it } from "vitest";
import { costText } from "./cost.js";
import type { PastStory } from "./history.js";
import { byKind, byModel, summarize } from "./insights.js";
import type { RunRecord } from "./run-record.js";
import type { StoryState } from "./stories.js";

let next = 1;
/** One round of an agent, which proved 2 of 2 criteria unless you say otherwise. */
const round = (change: Partial<RunRecord> & { model?: string } = {}): RunRecord => {
  const { model = "a", ...rest } = change;
  return {
    ...{ run: next++, attempt: 1, round: 1, job: "implement", status: "ok" },
    used: { runtime: "claude-code", model, effort: null, tokens: null },
    ...{ usd: 1, whole: true, ms: null, proven: 2, criteria: 2 },
    ...rest,
  };
};
const story = (
  state: StoryState,
  records: RunRecord[],
  change: Partial<PastStory> = {},
): PastStory => ({
  ...{ number: next++, title: "x", url: "https://x", kind: "feature", state, msToMerge: null },
  costs: records.map(({ run, attempt, usd, whole }) => ({ run, attempt, usd: usd ?? 0, whole })),
  records,
  ...change,
});
const times = (count: number, make: () => PastStory) => Array.from({ length: count }, make);

it("AC1 of #214 the cost of a merged story has the failed, dropped and open work too", () => {
  const stories = [
    ...times(4, () => story("merged", [round()])),
    story("closed", [round({ usd: 3, status: "failed", proven: null }), round()]),
    story("running", [round({ usd: 2 })]),
  ];
  expect(summarize(stories)).toMatchObject({
    ...{ stories: 6, finished: 5, merged: 4 },
    cost: { usd: 10, whole: true },
    costOfMerged: { usd: 2.5, whole: true },
  });
});

it("AC1 of #214 has no cost of a merged story when none is merged", () => {
  expect(summarize(times(5, () => story("closed", [round()]))).costOfMerged).toBeNull();
});

it("AC2 of #214 gives the part proven in the first round, and the rounds", () => {
  const two = () => {
    const first = round({ proven: 1 });
    return story("merged", [first, { ...first, round: 2, proven: 2 }]);
  };
  const summary = summarize([...times(3, () => story("merged", [round()])), ...times(2, two)]);
  expect(summary.firstRound).toEqual({ proven: 3, of: 5 });
  expect(summary.rounds).toBe(1.4);
  // AC6 of #400: a run that only asked is no round.
  const asked = () => story("merged", [round({ status: "asked", proven: null }), round()]);
  expect(summarize(times(5, asked))).toMatchObject({ firstRound: { proven: 5, of: 5 }, rounds: 1 });
});

it("AC2 of #214 a story whose first run is not known does not count as proven or not", () => {
  const old = { run: 0, attempt: 1, usd: 1, whole: true };
  const unknown = () => {
    const record = round();
    return story("merged", [record], { costs: [old, { ...old, run: record.run }] });
  };
  const known = times(5, () => story("merged", [round()]));
  const summary = summarize([...known, unknown(), story("merged", [], { costs: [old] })]);
  expect(summary).toMatchObject({ finished: 7, firstRound: { proven: 5, of: 5 }, rounds: 1 });
});

it("AC2 of #214 groups by kind, with at least when a part of the cost is not known", () => {
  const groups = byKind([
    ...times(5, () => story("merged", [round()], { kind: "bug" })),
    ...times(6, () => story("merged", [round({ whole: false })])),
  ]);
  expect(groups.map(({ name, merged }) => [name, merged])).toEqual([
    ["feature", 6],
    ["bug", 5],
  ]);
  const costs = groups.map(({ costOfMerged }) => costOfMerged && costText(costOfMerged));
  expect(costs).toEqual(["at least $1.00", "about $1.00"]);
});

it("AC3 of #214 fewer than 5 finished stories have a count and no rate", () => {
  const few = [
    ...times(4, () => story("merged", [round()])),
    ...times(9, () => story("review", [round()])),
  ];
  expect(summarize(few)).toMatchObject({
    ...{ stories: 13, finished: 4, merged: 4, enough: false },
    ...{ costOfMerged: null, firstRound: null, rounds: null },
  });
  expect(summarize([...few, story("closed", [round()])]).enough).toBe(true);
});

it("AC4 of #214 a story of two models has a group of its own, and counts once", () => {
  const groups = byModel([
    story("merged", [round(), round()]),
    story("merged", [round(), round({ model: "b" })]),
    story("merged", [round({ model: "b" })]),
    story("merged", [], { costs: [{ run: 1, attempt: 1, usd: 1, whole: true }] }),
    story("waiting", []),
  ]);
  expect(groups.map(({ name, stories }) => [name, stories])).toEqual([
    ["claude-code/a", 1],
    ["claude-code/b", 1],
    ["several", 1],
    ["unknown", 2],
  ]);
});

it("AC4 of #214 the model of the review does not change the group", () => {
  const work = round();
  const review = { ...round({ model: "b" }), job: "review", run: work.run } as const;
  expect(byModel([story("merged", [work, review])]).map(({ name }) => name)).toEqual([
    "claude-code/a",
  ]);
});

it("AC3 of #255 counts the real cost of a model that is not in the list", () => {
  const stories = times(5, () => story("merged", [round({ model: "brand-new-9", usd: 0.7 })]));
  expect(byModel(stories)).toMatchObject([
    { name: "claude-code/brand-new-9", merged: 5, costOfMerged: { usd: 0.7, whole: true } },
  ]);
});

it("counts stories without Forge as delivered, and leaves them out of the cost of a merged one", () => {
  const outside = () => story("merged", [], { outside: true });
  const stories = [...times(5, () => story("merged", [round()])), ...times(5, outside)];
  expect(summarize(stories)).toMatchObject({
    ...{ stories: 10, finished: 10, merged: 10 },
    costOfMerged: { usd: 1, whole: true },
  });
  expect(byModel(stories).map(({ name, merged }) => [name, merged])).toContainEqual([
    "without Forge",
    5,
  ]);
  // Five stories without Forge are not enough to say what one of Forge costs.
  expect(summarize([story("merged", [round()]), ...times(5, outside)]).costOfMerged).toBeNull();
});
