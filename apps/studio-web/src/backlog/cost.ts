import type { RunLimit } from "../../../../src/github/starter.js";

/** Agents count in dollars, credits, steps or tokens, and these are never added up. */
export function costOf(limits: (RunLimit | undefined)[]): string {
  let usd = 0;
  let credits = 0;
  let steps = 0;
  let tokens = 0;
  for (const limit of limits) {
    if (!limit) continue;
    if ("usd" in limit) usd += limit.usd;
    else if ("credits" in limit) credits += limit.credits;
    else if ("steps" in limit) steps += limit.steps;
    else tokens += limit.tokens;
  }
  const parts = [
    usd > 0 && `$${usd.toFixed(2)}`,
    credits > 0 && `${credits} Copilot credits`,
    steps > 0 && `${steps} steps of OpenCode`,
    tokens > 0 && `${tokens.toLocaleString("en-US")} tokens of Codex`,
  ];
  return parts.filter(Boolean).join(" and ");
}
