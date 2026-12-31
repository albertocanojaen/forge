import { expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { type Try, triesOf } from "./experience.js";
import type { PastStory } from "./history.js";
import { chooseSetup, type RoutedStory } from "./route.js";
import type { RunRecord } from "./run-record.js";

const criteria = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `AC${i + 1}`, text: "x" }));
const small: RoutedStory = {
  ...{ kind: "feature", title: "Show the total", story: "", readFirst: "" },
  criteria: criteria(1),
};
const large = { ...small, criteria: criteria(5) };
let run = 0;
const tries = (count: number, model: "haiku" | "sonnet", change: Partial<Try> = {}): Try[] =>
  Array.from({ length: count }, () => ({
    ...{ kind: "feature", runtime: "claude-code", solved: true, criteria: 5, run: ++run },
    merged: true,
    ...(model === "haiku"
      ? { model: "claude-haiku-5-5", effort: "medium", usd: 0.1 }
      : { model: "claude-sonnet-5-6", effort: null, usd: 0.5 }),
    ...change,
  }));
const choose = (story: RoutedStory, all: Try[], file = "") =>
  chooseSetup(story, parseConfig(file), all);

it("AC1 of #244 takes the cheaper setup when it solved as many, and names the numbers", () => {
  const all = [
    ...tries(9, "haiku"),
    ...tries(1, "haiku", { solved: false }),
    ...tries(9, "sonnet"),
  ];
  const worse = [...all, ...tries(1, "sonnet", { solved: false })];
  expect(choose(large, []).level).toBe("file");
  const { level, reason } = choose(large, worse);
  expect(level).toBe("economy");
  expect(reason).toContain("cheaper setup solved 9 of 10 in the first round, for about $0.10 each");
  expect(reason).toContain("the one of forge.yml 9 of 10 in the first round, for about $0.50 each");
  expect(reason).not.toContain("Fixed rules");
  // It solved fewer, so nothing changes.
  expect(choose(large, [...all, ...tries(1, "sonnet")]).level).toBe("file");
});

it("AC1 of #244 does not use what small stories say for a larger one, or a setup that costs more", () => {
  const same = tries(10, "sonnet");
  expect(choose(large, [...same, ...tries(10, "haiku", { criteria: 4 })]).level).toBe("file");
  expect(choose(large, [...same, ...tries(10, "haiku", { usd: 0.6 })]).level).toBe("file");
});

it("AC2 of #244 lets the fixed rules decide with too few stories or unknown costs, and says so", () => {
  const enough = tries(10, "sonnet");
  for (const [cheap, count] of [
    [tries(9, "haiku"), 9],
    [[...tries(9, "haiku"), ...tries(5, "haiku", { usd: null })], 9],
    [tries(20, "haiku", { kind: "bug" }), 0],
    [tries(20, "haiku", { effort: "low" }), 0],
  ] as const) {
    const { level, reason } = choose(large, [...enough, ...cheap]);
    expect(level).toBe("file");
    expect(reason).toContain(`Fixed rules decided, because a comparison needs 10`);
    expect(reason).toContain(`there are ${count} and 10.`);
  }
});

it("AC3 of #244 goes back to the stronger setup after three stories that needed another round", () => {
  const good = [...tries(30, "haiku"), ...tries(10, "sonnet")];
  const failed = { solved: false, usd: null };
  expect(choose(small, [...good, ...tries(2, "haiku", failed)]).level).toBe("economy");
  const { level, setup, reason } = choose(small, [...good, ...tries(3, "haiku", failed)]);
  expect([level, setup.agent.model]).toEqual(["file", "claude-sonnet-5-6"]);
  expect(reason).toContain("The last 3 stories");
  expect(choose(small, [...tries(3, "haiku", failed), ...tries(1, "haiku")]).level).toBe("economy");

  // Also when the cheapest model is the one of the file.
  const file = "agent: { model: claude-haiku-5-5, effort: medium, max_usd: 1 }";
  expect(choose(small, tries(2, "haiku", failed), file).level).toBe("file");
  const back = choose(small, tries(3, "haiku", failed), file);
  expect(back.setup.agent).toMatchObject({ model: "claude-sonnet-5-6", max_usd: 1 });
});

it("AC4 of #244 changes nothing for a story that must not have the cheapest setup", () => {
  const all = [...tries(20, "haiku"), ...tries(10, "sonnet")];
  const story = { ...small, title: "Refund an order" };
  expect(choose(story, all)).toEqual(choose(story, []));
  expect(choose(story, all).level).toBe("careful");
});

it("reads how a story went from its first round and its whole cost", () => {
  const record = (change: Partial<RunRecord>): RunRecord => ({
    ...{ run: 5, attempt: 1, round: 1, job: "implement", status: "ok", usd: 1, whole: true },
    used: { runtime: "claude-code", model: "m", effort: "high", tokens: null },
    ...{ ms: null, proven: 2, criteria: 2 },
    ...change,
  });
  const past = (records: RunRecord[], change: Partial<PastStory> = {}): PastStory => ({
    ...{ number: 1, title: "x", url: "https://x", kind: "bug", state: "merged", msToMerge: null },
    costs: [{ run: 5, attempt: 1, usd: 1.5, whole: true }],
    ...{ records, ...change },
  });
  const review = record({ job: "review", used: null });
  expect(triesOf([past([record({}), review])])).toEqual([
    {
      ...{ kind: "bug", runtime: "claude-code", model: "m", effort: "high" },
      ...{ solved: true, usd: 1.5, criteria: 2, run: 5, merged: true },
    },
  ]);
  // AC6 of #400: a run that only asked is no try, but its cost is a part of the story.
  const asked = record({ run: 4, status: "asked", proven: null });
  expect(triesOf([past([asked, record({})])])).toMatchObject([{ solved: true, usd: 1.5, run: 5 }]);
  expect(triesOf([past([asked])])).toEqual([]);
  const second = record({ round: 2 });
  const unknown = [{ run: 5, attempt: 1, usd: 1, whole: false }];
  expect(
    triesOf([
      past([record({}), second]),
      past([record({ proven: 1 })]),
      past([record({})], { costs: unknown }),
    ]).map(({ solved, usd }) => [solved, usd]),
  ).toEqual([
    [false, 1.5],
    [false, 1.5],
    [true, null],
  ]);
  const nothing = [
    past([record({})], { state: "check" }),
    past([record({ used: null })]),
    past([]),
  ];
  expect(triesOf(nothing)).toEqual([]);
});
