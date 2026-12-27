import { expect, it } from "vitest";
import { costOf } from "./cost.js";

it("never adds up dollars, credits, steps and tokens", () => {
  expect(costOf([{ usd: 2 }, { usd: 1.5 }, { credits: 300 }, undefined])).toBe(
    "$3.50 and 300 Copilot credits",
  );
  expect(costOf([{ credits: 30 }, { credits: 40 }])).toBe("70 Copilot credits");
  expect(costOf([{ usd: 1 }, { steps: 40 }])).toBe("$1.00 and 40 steps of OpenCode");
  expect(costOf([{ tokens: 500_000 }, { tokens: 1 }])).toBe("500,001 tokens of Codex");
});
