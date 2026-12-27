import type { AutopilotRun } from "./autopilot.js";
import { type Cost, costText } from "./cost.js";

/** From this part on, a person hears of it before each start. */
export const NEARLY = 0.8;

/** The first moment of the month, in UTC as on GitHub. */
export function monthOf(now: number): number {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth());
}

/** What the attempts of these runs said that they cost. It is not whole when one said nothing. */
export function costSince(runs: AutopilotRun[], since: number): Cost {
  const attempts = runs
    .filter(({ startedAt }) => Date.parse(startedAt) >= since)
    .flatMap(({ attempts, costs }) =>
      Array.from({ length: attempts }, (_, i) => costs.find(({ attempt }) => attempt === i + 1)),
    );
  return {
    usd: Number(attempts.reduce((sum, cost) => sum + (cost?.usd ?? 0), 0).toFixed(6)),
    whole: attempts.every((cost) => cost?.whole === true),
  };
}

/** The budget of a group for this month, with the words for a person. */
export type Budget = {
  group: string;
  limit: string;
  spent: string;
  left: string;
  /** From 0 to 1, of what is known. */
  part: number;
  state: "fine" | "nearly" | "spent";
};

export function budgetOfMonth(group: string, limit: number, cost: Cost): Budget {
  const left = Math.max(0, limit - cost.usd);
  const state = cost.usd >= limit ? "spent" : cost.usd >= limit * NEARLY ? "nearly" : "fine";
  return {
    ...{ group, state, limit: `$${limit.toFixed(2)}`, spent: costText(cost) },
    left: left === 0 ? "nothing" : `${cost.whole ? "about" : "at most"} $${left.toFixed(2)}`,
    part: Math.min(1, cost.usd / limit),
  };
}
