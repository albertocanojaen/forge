import { expect, it } from "vitest";
import { budgetOfMonth } from "./budget.js";
import { parseConfig } from "./config.js";
import type { Try } from "./experience.js";
import type { PastStory } from "./history.js";
import type { RoutedStory } from "./route.js";
import type { RunRecord } from "./run-record.js";
import { type TrialInput, trialOf } from "./trial.js";

const HAIKU = "claude-haiku-5-5";
const on = { forgedev: { trials: true } };
const safe: RoutedStory = {
  kind: "feature",
  title: "Show the total",
  story: "As a customer I want the total.",
  criteria: [1, 2, 3, 4, 5].map((one) => ({ id: `AC${one}`, text: "The page shows it" })),
  readFirst: "- src/cart.ts",
};
const ask = (change: Partial<TrialInput> = {}, file: object = on) => {
  const config = parseConfig(JSON.stringify(file));
  const usual = { agent: config.agent };
  return trialOf({
    ...{ story: safe, config, tries: [], usual, past: [] },
    budget: undefined,
    ...change,
  });
};
/** `i` is also the order of the starts. */
const past = (i: number, by?: RunRecord["by"], change: Partial<PastStory> = {}): PastStory =>
  ({
    ...{ number: i, title: `Old ${i}`, url: "https://github.com/o/r/issues/1", kind: "bug" },
    ...{
      state: "merged",
      costs: [],
      msToMerge: null,
      body: "## Acceptance criteria\n\n- AC1: It works",
    },
    startedAt: new Date(Date.UTC(2026, 0, i)).toISOString(),
    records: [
      {
        ...{ run: i, attempt: 1, round: 1, job: "implement", used: null, status: "ok", usd: 1 },
        ...{ whole: true, ms: null, proven: 1, criteria: 1, ...(by && { by }) },
      },
    ],
    ...change,
  }) as PastStory;
const nine = [2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => past(i));

it("AC1 of #253 at most one of ten safe stories in a row is a trial", () => {
  expect(ask()).toMatchObject({
    level: "economy",
    setup: { agent: { model: HAIKU } },
    reason: expect.stringContaining("This is a trial: 0 finished stories of this kind"),
  });
  expect(ask({ past: [past(1, "trial"), ...nine] })).toBeDefined();
  expect(ask({ past: [past(1, "trial"), ...nine.slice(1)] })).toBeUndefined();
  // Work on payments is never safe, so it does not count as one of the ten.
  const pay = past(11, undefined, { title: "Pay with a card" });
  expect(ask({ past: [past(1, "trial"), ...nine.slice(1), pay] })).toBeUndefined();
  // The one that runs now can be a trial, and nobody knows it yet.
  const running = past(11, undefined, { state: "running", records: [] });
  expect(ask({ past: [...nine, running] })).toBeUndefined();
  expect(ask({ past: undefined })).toBeUndefined();
});

it("AC1 of #253 learns no more from ten results, or from a setup that keeps failing", () => {
  const tried = (solved: boolean): Try => ({
    ...{ kind: "feature", runtime: "claude-code", model: HAIKU, effort: "medium", solved },
    ...{ usd: 0.1, criteria: 1, merged: true, run: 1 },
  });
  expect(ask({ tries: Array.from({ length: 9 }, () => tried(true)) })).toBeDefined();
  expect(ask({ tries: Array.from({ length: 10 }, () => tried(true)) })).toBeUndefined();
  expect(ask({ tries: [false, false, false].map(tried) })).toBeUndefined();
});

it.each<[string, Partial<TrialInput>, object?]>([
  ["is about payments", { story: { ...safe, title: "Pay with a card" } }],
  ["names a protected path", { story: { ...safe, readFirst: "- .github/workflows/ci.yml" } }],
  ["is a refactoring", { story: { ...safe, kind: "refactor" } }],
  ["has no kind", { story: { ...safe, kind: "unknown" } }],
  [
    "has less than a fifth of the budget",
    { budget: budgetOfMonth("Shop", 10, { usd: 8.01, whole: true }) },
  ],
  ["has the cheapest model already", {}, { ...on, agent: { model: HAIKU } }],
  ["is for another agent", {}, { ...on, agent: { runtime: "copilot" } }],
])("AC3 of #253 is never a trial when it %s", (_name, change, file) => {
  expect(ask(change, file)).toBeUndefined();
});

it("AC3 AC5 of #253 a fifth of the budget is enough, and without the line there is none", () => {
  const budget = budgetOfMonth("Shop", 10, { usd: 8, whole: true });
  expect(ask({ budget })).toBeDefined();
  for (const file of [{}, { forgedev: {} }, { forgedev: { trials: false } }]) {
    expect(ask({}, file)).toBeUndefined();
  }
});
