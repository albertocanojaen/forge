import { expect, it } from "vitest";
import { chooseAgent } from "./choose-agent.js";
import { parseConfig, type Runtime } from "./config.js";
import type { Try } from "./experience.js";
import type { RoutedStory } from "./route.js";

const small: RoutedStory = {
  kind: "feature",
  title: "Show the total",
  story: "As a customer I want the total.",
  criteria: [{ id: "AC1", text: "The page shows the total" }],
  readFirst: "- src/cart.ts",
};
const settings = parseConfig(
  JSON.stringify({
    agent: { max_usd: 3 },
    other_agents: [{ runtime: "copilot", max_credits: 200 }, { runtime: "codex" }],
  }),
);
const BOTH: Runtime[] = ["copilot", "codex"];
const MODELS = {
  "claude-code": { model: "claude-haiku-5-5", effort: "medium" },
  copilot: { model: "auto", effort: null },
  codex: { model: "gpt-6-luna", effort: null },
};
/** Finished stories with the cheap setup of an agent. */
const tried = (runtime: keyof typeof MODELS, count: number, more: Partial<Try> = {}): Try[] =>
  Array.from({ length: count }, (_, run) => ({
    ...{ kind: "feature", runtime, ...MODELS[runtime], solved: true, usd: 0.5, criteria: 2 },
    ...{ merged: true, run, ...more },
  }));
const choose = (tries: Try[], story: Partial<RoutedStory> = {}, ready = BOTH) =>
  chooseAgent({ ...small, ...story }, settings, tries, ready);
const agentOf = (...input: Parameters<typeof choose>) => choose(...input).setup.agent.runtime;
const all = (copilot: Partial<Try> = {}) => [
  ...tried("claude-code", 10),
  ...tried("copilot", 10, { usd: 0.1, ...copilot }),
  ...tried("codex", 10, { usd: null }),
];

it("AC2 of #437 takes another agent that solved as many stories for less", () => {
  const { setup, reason } = choose(all());
  expect(setup.agent).toMatchObject({ runtime: "copilot", max_credits: 100 });
  expect(setup.later_rounds).toBeUndefined();
  expect(reason).toBe(
    "Of the finished stories of this kind, this agent solved 10 of 10 in the first round, for about $0.10 each, and the default one 10 of 10 in the first round, for about $0.50 each.",
  );
  expect(agentOf(all({ usd: 0.6 }))).toBe("claude-code");
  const failed = [...tried("copilot", 1, { solved: false, usd: 0.1 }), ...all().slice(0, 19)];
  expect(agentOf([...failed, ...tried("codex", 10, { usd: null })])).toBe("claude-code");
  // The results are of stories with two criteria.
  const criteria = [1, 2, 3].map((id) => ({ id: `AC${id}`, text: "x" }));
  expect(agentOf(all(), { criteria })).toBe("claude-code");
  // Another kind has no results yet.
  expect(agentOf(all(), { kind: "bug" })).toBe("claude-code");
});

it("AC3 of #437 learns from small stories in turn, first with the default agent", () => {
  const tries: Try[] = [];
  const turns = Array.from({ length: 6 }, (_, run) => {
    const agent = agentOf(tries) as keyof typeof MODELS;
    tries.push(...tried(agent, 1, { run }));
    return agent;
  });
  expect(turns).toEqual([
    ...["claude-code", "copilot", "codex", "claude-code", "copilot", "codex"],
  ]);
  expect(choose(tried("claude-code", 1)).reason).toBe(
    "The story is small and safe, so ForgeDev learns from it: this agent has 0 finished stories of this kind, and a comparison needs 10.",
  );
  expect(agentOf(tried("claude-code", 1), { kind: "refactor" })).toBe("claude-code");
  expect(agentOf(tried("claude-code", 1), { story: "x".repeat(2_001) })).toBe("claude-code");
});

it.each([
  { title: "Refund an order" },
  { story: "The admin can log in" },
  { readFirst: "- .github/workflows/ci.yml" },
  { kind: "unknown" as const },
])("AC4 of #437 keeps the default agent for %o", (story) => {
  expect(agentOf(all(), story)).toBe("claude-code");
  expect(agentOf(tried("claude-code", 1), story)).toBe("claude-code");
});

it("AC5 of #437 takes no agent without a key, or whose last stories all needed another round", () => {
  expect(agentOf(all(), {}, [])).toBe("claude-code");
  expect(agentOf(tried("claude-code", 1), {}, ["codex"])).toBe("codex");
  const failing = tried("copilot", 3, { solved: false });
  expect(agentOf([...tried("claude-code", 5), ...failing], {}, ["copilot"])).toBe("claude-code");
});

it("AC6 of #437 stays inside the limits of forge.yml, and gives the same answer again", () => {
  const tight = parseConfig(
    JSON.stringify({ other_agents: [{ runtime: "copilot", max_credits: 40, timeout_minutes: 5 }] }),
  );
  const one = () => chooseAgent(small, tight, tried("claude-code", 1), BOTH);
  expect(one().setup.agent).toMatchObject({ max_credits: 40, timeout_minutes: 5 });
  expect(one()).toEqual(one());
});
