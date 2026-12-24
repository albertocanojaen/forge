import type { RunLimit } from "../../../../src/github/starter.js";

/** Agents count in dollars or in credits, and these are never added up. */
export function costOf(limits: (RunLimit | undefined)[]): string {
  let usd = 0;
  let credits = 0;
  for (const limit of limits) {
    if (!limit) continue;
    if ("usd" in limit) usd += limit.usd;
    else credits += limit.credits;
  }
  const parts = [usd > 0 && `$${usd.toFixed(2)}`, credits > 0 && `${credits} Copilot credits`];
  return parts.filter(Boolean).join(" and ");
}
