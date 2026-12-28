import { z } from "zod";

/** What an agent says that it used. The name of the fields in `run.json` and `review.json`. */
export const spentFields = {
  /** At list prices. `null` when the agent did not say it, or guessed the price. */
  costUsd: z.number().nonnegative().nullable(),
  /** The agent was stopped, so it used more than it could say. */
  costIncomplete: z.literal(true).optional(),
  /** The attempt of the workflow run that paid it. A later attempt can use its files again. */
  attempt: z.int().positive().optional(),
};
export type Spent = { costUsd: number | null; costIncomplete?: true | undefined };

/** Dollars. When they are not the whole cost, the rest is unknown. */
export type Cost = { usd: number; whole: boolean };
export const runCostSchema = z.strictObject({
  run: z.int().positive(),
  attempt: z.int().positive(),
  usd: z.number().nonnegative().max(1_000_000),
  whole: z.boolean(),
});
/** What one attempt of a workflow run cost, with its review. */
export type RunCost = z.infer<typeof runCostSchema>;

/** GitHub documents that 1 AI credit is $0.01. */
export const CREDITS_PER_USD = 100;

export const costOf = (spent: Spent | undefined): Cost => ({
  usd: spent?.costUsd ?? 0,
  whole: typeof spent?.costUsd === "number" && !spent.costIncomplete,
});

/** An amount that nobody knows is `null`, and then the sum is not the whole cost. */
export const addCosts = (costs: { usd: number | null; whole: boolean }[]): Cost => ({
  // Without the noise of adding fractions.
  usd: Number(costs.reduce((sum, { usd }) => sum + (usd ?? 0), 0).toFixed(6)),
  whole: costs.every(({ usd, whole }) => whole && usd !== null),
});

/** For people. Never $0 for a cost that nobody knows. */
export function costText({ usd, whole }: Cost): string {
  if (usd === 0) return whole ? "nothing" : "unknown";
  if (!whole) return `at least $${usd.toFixed(2)}`;
  return usd < 0.01 ? "less than $0.01" : `about $${usd.toFixed(2)}`;
}

/** One entry for each attempt, the oldest first. The last one of the same attempt counts. */
export function mergeCosts(costs: RunCost[]): RunCost[] {
  const byAttempt = new Map(costs.map((one) => [`${one.run}/${one.attempt}`, one]));
  return [...byAttempt.values()].sort((a, b) => a.run - b.run || a.attempt - b.attempt);
}

const MAX_COSTS = 100;

/** A line at the end of a comment, which people do not see. It has the amounts without rounding. */
export const writeCosts = (costs: RunCost[]) =>
  `<!-- forge:costs ${JSON.stringify(mergeCosts(costs).slice(-MAX_COSTS))} -->`;

/** Only at the end, because the text before it can hold words of an agent. */
export function readCosts(body: string): RunCost[] {
  const [, list = ""] =
    /(?:^|\n)<!-- forge:costs (\[.*\]) -->\s*(?:<!-- forge:proof -->\s*)?$/.exec(body) ?? [];
  try {
    return z.array(runCostSchema).max(MAX_COSTS).parse(JSON.parse(list));
  } catch {
    return [];
  }
}
