import { expect, it } from "vitest";
import { parseConfig } from "./config.js";
import type { PastStory } from "./history.js";
import { type OldStory, replay, replayText } from "./replay.js";

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-6";
const day = (number: number) =>
  new Date(Date.UTC(2026, 0, 1) + number * 24 * 60 * 60 * 1_000).toISOString();
const text = (criteria: number) =>
  `## Acceptance criteria\n\n${Array.from({ length: criteria }, (_, i) => `- AC${i + 1}: x`).join("\n")}`;

let next = 0;
/** A story that ran on one day and was merged at its end. */
function old(model: string, change: Partial<PastStory> = {}, usd: number | null = 0.5): OldStory {
  const number = ++next;
  const cost = { run: number, attempt: 1, usd: usd ?? 0, whole: usd !== null };
  const effort = model === HAIKU ? "medium" : null;
  const story: PastStory = {
    ...{ number, title: "Show it", url: "https://x", kind: "feature", state: "merged" },
    ...{ msToMerge: null, body: text(1), startedAt: day(number), finishedAt: day(number + 0.5) },
    costs: [cost],
    records: [
      {
        ...{ ...cost, round: 1, job: "implement", status: "ok", ms: null, proven: 1, criteria: 1 },
        used: { runtime: "claude-code", model, effort, tokens: null },
      },
    ],
    ...change,
  };
  return { repo: "o/r", story, config: parseConfig("") };
}
const many = (count: number, make: () => OldStory) => Array.from({ length: count }, make);

it("AC1 of #245 chooses with only the stories that were finished before", () => {
  next = 0;
  const large = { body: text(5) };
  const five = (one: OldStory) => {
    for (const record of one.story.records) Object.assign(record, { proven: 5, criteria: 5 });
    return one;
  };
  const past = [
    ...many(10, () => five(old(HAIKU, large, 0.1))),
    ...many(10, () => five(old(SONNET, large))),
  ];
  const chosen = (last: OldStory) => replay([last, ...past]).stories[0]?.chosen;
  // After all 20, the numbers speak for the cheaper setup. The fixed rules do not.
  expect(chosen(old(SONNET, large))).toBe(`${HAIKU} medium`);
  // This one started before the last of them was finished.
  expect(chosen(old(SONNET, { ...large, startedAt: day(20.5) }))).toBe(SONNET);
  expect(chosen(old(SONNET, { ...large, startedAt: day(20.6) }))).toBe(`${HAIKU} medium`);
});

it("AC2 of #245 uses the real cost only where the choice really ran, and guesses nothing", () => {
  const all = [
    old(HAIKU, {}, 0.1),
    old(SONNET),
    old("claude-opus-5-6", {}, 9),
    old(HAIKU, {}, null),
  ];
  const result = replay(all);
  expect(result.stories.map((one) => one.result)).toEqual([
    { solved: true, usd: 0.1 },
    undefined,
    undefined,
    { solved: true, usd: null },
  ]);
  expect(result.forgedev).toEqual({ count: 1, solved: 1, mean: 0.1 });
  expect(result.file).toEqual({ count: 1, solved: 1, mean: 0.5 });
  const lines = replayText(result).split("\n");
  expect(lines[1]).toMatch(/haiku-5-5 medium: \$0\.10, solved in the first round$/);
  expect(lines[2]).toMatch(/haiku-5-5 medium: not known, because it ran with claude-sonnet-5-6$/);
  expect(lines[3]).toContain("not known, because it ran with claude-opus-5-6");
  expect(lines[4]).toContain("cost not known");
  expect(lines.join()).not.toContain("9.00");
});

it("AC2 of #245 compares only stories where the two setups differ", () => {
  // A sensitive story gets the setup of the file from both.
  const { stories, forgedev, file } = replay([old(SONNET, { title: "Refund an order" })]);
  expect(stories).toMatchObject([{ same: true, result: { usd: 0.5 } }]);
  expect([forgedev.count, file.count]).toEqual([0, 0]);
});

it("AC3 of #245 gives no verdict with too few stories, and says how many are missing", () => {
  const few = replayText(replay([...many(10, () => old(HAIKU)), ...many(7, () => old(SONNET))]));
  expect(few).toContain("No verdict yet.");
  expect(few).toContain("Missing: 3 more with the one of forge.yml.");
  expect(replayText(replay([]))).toContain(
    "Missing: 10 more with the setup of ForgeDev and 10 more with the one of forge.yml.",
  );
});

it("AC3 of #245 gives a verdict with enough stories, also when it is a bad one", () => {
  const failed = (): OldStory => {
    const one = old(HAIKU, {}, 0.1);
    for (const record of one.story.records) record.proven = 0;
    return one;
  };
  const file = many(10, () => old(SONNET));
  const say = (cheap: OldStory[]) => replayText(replay([...cheap, ...file]));
  const good = say(many(10, () => old(HAIKU, {}, 0.1)));
  expect(good).toContain("ForgeDev saved money, and solved as many.");
  expect(good).toContain("about $0.10 each, 10 of 10 solved");
  expect(say([failed(), ...many(9, () => old(HAIKU, {}, 0.1))])).toContain("but solved fewer");
  expect(say(many(10, () => old(HAIKU, {}, 0.7)))).toContain("did not save money");
});

it("counts the stories that say too little, and shows no text of a story", () => {
  const unknown = { body: "Later" };
  const result = replay([
    ...[old(HAIKU, unknown), old(HAIKU, { startedAt: undefined }), old(HAIKU, { records: [] })],
    old(HAIKU, { title: "::error::evil" }),
  ]);
  expect([result.left, result.stories.length]).toEqual([3, 1]);
  expect(replayText(result)).toContain("3 more say too little");
  expect(replayText(result)).not.toContain("evil");
});
