import { expect, it } from "vitest";
import { AGENT_GUIDE } from "./agent-guide.js";
import { parseConfig } from "./config.js";
import type { Try } from "./experience.js";
import type { PastStory } from "./history.js";
import { type AdviceFacts, adviseModels, newerThan } from "./model-advice.js";

const NOW = Date.parse("2026-03-01T00:00:00Z");
const ago = (days: number) => NOW - days * 24 * 60 * 60 * 1_000;
const [HAIKU, SONNET, OPUS] = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"];
let run = 0;
const tries = (count: number, model = SONNET, change: Partial<Try> = {}): Try[] =>
  Array.from({ length: count }, () => ({
    ...{ kind: "feature", runtime: "claude-code", model, effort: null, criteria: 2, run: ++run },
    ...{ solved: true, usd: model === HAIKU ? 0.1 : 0.5, merged: true, ...change },
  }));
const advise = ({ file = "", ...facts }: Partial<AdviceFacts> & { file?: string }) =>
  adviseModels({
    ...{ repo: "o/r", config: parseConfig(file), tries: [], stories: [] },
    ...{ changedAt: ago(60), now: NOW, ...facts },
  });

it("AC1 of #254 says what to change, how many stories it knows, and the difference in cost", () => {
  const dropped = tries(2, HAIKU, { merged: false });
  const [card, ...more] = advise({ tries: [...tries(10, HAIKU), ...dropped, ...tries(14)] });
  expect(more).toEqual([]);
  expect(card).toMatchObject({
    ...{ why: "cheaper", part: "agent", title: "Take claude-haiku-5-5 in o/r" },
    from: { model: SONNET, effort: null },
    to: { model: HAIKU, effort: null },
  });
  expect(card?.text).toContain('Of the kind "feature", Forge knows 12 finished stories with it');
  expect(card?.text).toContain("and 14 with claude-sonnet-5-6");
  // The two that were not merged cost money too: $1.20 for 10.
  expect(card?.text).toContain("cost about $0.12 instead of about $0.50, so about $0.38 less");
});

it("AC1 of #254 gives no advice for a setup that is worse, also for only one kind", () => {
  const good = [...tries(12, HAIKU), ...tries(12)];
  const bugs = { kind: "bug" } as const;
  const worse = [...tries(12), ...tries(9, HAIKU), ...tries(3, HAIKU, { solved: false })];
  expect(advise({ tries: worse })).toEqual([]);
  expect(advise({ tries: [...tries(12, HAIKU, { usd: 0.5 }), ...tries(12)] })).toEqual([]);
  const bad = tries(12, HAIKU, { ...bugs, solved: false });
  expect(advise({ tries: [...good, ...tries(12, SONNET, bugs), ...bad] })).toEqual([]);
  expect(advise({ tries: [...good, ...tries(3, HAIKU, bugs)] })).toHaveLength(1);
});

it("AC1 of #254 takes no model or effort that Forge does not know, and no other agent", () => {
  for (const change of [{ model: "evil" }, { effort: "evil" }, { runtime: "codex" }]) {
    expect(advise({ tries: [...tries(12, HAIKU, change), ...tries(12)] })).toEqual([]);
  }
});

const story = (model: string | null, days: number, change: Partial<PastStory> = {}): PastStory => ({
  ...{ number: ++run, title: "x", url: "u", kind: "feature", state: "merged", costs: [] },
  ...{ msToMerge: null, finishedAt: new Date(ago(days)).toISOString() },
  records: [
    {
      ...{ run, attempt: 1, round: 1, job: "implement", status: "ok", usd: 1, whole: true },
      used: { runtime: "claude-code", model, effort: null, tokens: null },
      ...{ ms: null, proven: 1, criteria: 1 },
    },
  ],
  ...change,
});
const many = (count: number, model: string | null, days = 5) =>
  Array.from({ length: count }, () => story(model, days));

it("AC2 of #254 names the repo of a model that no run used, and what to take instead", () => {
  const stories = [...many(4, HAIKU), ...many(1, OPUS), ...many(9, SONNET, 40)];
  const [card] = advise({ stories });
  expect(card).toMatchObject({ why: "unused", to: { model: HAIKU, effort: null } });
  expect(card?.title).toBe("o/r does not use claude-sonnet-5-6");
  expect(card?.text).toContain("Take claude-haiku-5-5 instead: 4 of the last 5 finished stories");
});

it("AC2 of #254 does not call a model unused when it may be in use, or is new in the file", () => {
  const stories = many(6, HAIKU);
  expect(advise({ stories })).toHaveLength(1);
  expect(advise({ stories, changedAt: ago(3) })).toEqual([]);
  expect(advise({ stories, changedAt: undefined })).toEqual([]);
  const open = { state: "running", finishedAt: undefined } as const;
  const cost = { run: 1, attempt: 1, usd: 1, whole: true };
  for (const other of [
    ...[story(SONNET, 0, open), story(null, 2)],
    story(null, 2, { records: [], costs: [cost] }),
  ]) {
    expect(advise({ stories: [...stories, other] })).toEqual([]);
  }
});

it("AC2 of #254 knows an old model in each place of forge.yml", () => {
  const file = `agent: { model: claude-opus-5-5, effort: high }
later_rounds: { model: claude-3-opus-20240229 }
review: { model: claude-haiku-4-5 }`;
  const cards = advise({ file });
  expect(cards.map(({ part, why, to }) => [part, why, to])).toEqual([
    ["agent", "old", { model: OPUS }],
    ["later_rounds", "old", { model: OPUS }],
    ["review", "old", { model: HAIKU }],
  ]);
  expect(cards[0]?.title).toBe("o/r uses an old model");
  expect(cards[2]?.title).toBe("o/r uses an old model for the AI review");
});

it.each([
  ["claude-code", "claude-sonnet-4-20250514", SONNET],
  ["claude-code", "claude-3-5-haiku-latest", HAIKU],
  ["opencode", "anthropic/claude-opus-5-5", `anthropic/${OPUS}`],
  ["codex", "gpt-6-sol", "gpt-6.2-sol"],
  ["claude-code", SONNET, undefined],
  ["claude-code", "claude-opus-6", undefined],
  ["claude-code", "opus", undefined],
  ["codex", "gpt-5", undefined],
  ["copilot", "claude-opus-5-5", undefined],
] as const)("AC2 of #254 with %s, instead of %s takes %s", (runtime, model, newer) => {
  expect(newerThan(model, AGENT_GUIDE[runtime].models)?.id).toBe(newer);
});

it("AC4 of #254 gives no card and no guess with too few stories", () => {
  expect(advise({ tries: [...tries(9, HAIKU), ...tries(20)] })).toEqual([]);
  expect(advise({ tries: [...tries(20, HAIKU), ...tries(9)] })).toEqual([]);
  // Without a known cost, a story says nothing about money.
  expect(advise({ tries: [...tries(12, HAIKU, { usd: null }), ...tries(12)] })).toEqual([]);
  expect(advise({ tries: [...tries(12, HAIKU, { kind: "unknown" }), ...tries(12)] })).toEqual([]);
  expect(advise({ stories: many(4, HAIKU) })).toEqual([]);
});

it("AC3 of #255 guesses nothing about a model that is not in the list", () => {
  const model = "brand-new-9";
  // Cheaper than the one of the file, but nobody checked what it is.
  expect(advise({ tries: [...tries(12, model, { usd: 0.1 }), ...tries(12)] })).toEqual([]);
  expect(advise({ file: `agent: { model: ${model} }` })).toEqual([]);
  // As the model of the file, its real cost still counts in a comparison.
  const own = tries(12, model, { usd: 0.9 });
  const [card] = advise({ file: `agent: { model: ${model} }`, tries: [...own, ...tries(12)] });
  expect(card?.text).toContain("cost about $0.50 instead of about $0.90");
});
