import { z } from "zod";
import { addCosts, type Cost } from "./cost.js";
import type { Review } from "./review.js";
import type { TestResults } from "./test-report.js";

/** What the `judge` job leaves for the next round. */
export const ROUND_FILE = "round.json";
/** Where a later round finds that file, and the patch of the round before it. */
export const BEFORE = "before";
/** Below this part of the whole budget, a round could only waste the money. */
const SMALLEST = 0.1;

export const roundSchema = z.strictObject({
  /** Dollars for this round and all later ones, with their reviews. */
  left: z.number().positive(),
  /** Only what must still be solved. Names of tests and text of a model, so untrusted. */
  findings: z.array(z.string().min(1).max(2_100)).min(1).max(100),
});
export type Round = z.infer<typeof roundSchema>;

/** All rounds share it. The first one gets what a run without rounds may cost. */
export const budgetOf = (maxUsd: number, review: boolean) => (review ? 2 * maxUsd : maxUsd);

/** What the agent may cost in a round. Its review may cost the same. */
export const shareOf = (left: number, review: boolean) => (review ? left / 2 : left);

/** The tests that failed and the criteria that the reviewer did not accept. */
export function findingsOf(results: TestResults | undefined, review: Review | undefined): string[] {
  const tests = results && "report" in results ? results.report.tests : [];
  const verdicts = review && "verdicts" in review.result ? review.result.verdicts : [];
  return [
    ...tests.flatMap(({ name, status }) =>
      status === "failed" ? [`This test failed: ${name.slice(0, 500)}`] : [],
    ),
    ...verdicts.flatMap(({ id, verdict, reason }) =>
      verdict === "not_accepted" ? [`The reviewer did not accept ${id}: ${reason}`] : [],
    ),
  ];
}

type Judged = {
  /** Of all rounds together. */
  budget: number;
  /** What this round started with. */
  left: number;
  /** Of the agent and the reviewer in this round. */
  costs: Cost[];
  findings: string[];
  /** When the next round has a stronger setup, which costs more. */
  stronger?: boolean;
};

/**
 * The next round, or `undefined` when a person has to look now. "too_little" when only the money for
 * a stronger round is missing: it needs at least what this round cost.
 */
export function nextRound(judged: Judged): Round | "too_little" | undefined {
  const { budget, left, costs, findings, stronger = false } = judged;
  const { usd, whole } = addCosts(costs);
  // When nobody knows the whole cost, it could have been all of it.
  const rest = whole ? left - usd : 0;
  if (findings.length === 0 || !whole) return undefined;
  if (stronger && rest < Math.max(usd, budget * SMALLEST)) return "too_little";
  if (rest < budget * SMALLEST) return undefined;
  return { left: rest, findings: findings.slice(0, 100) };
}
