import { z } from "zod";
import type { Config } from "./config.js";
import { addCosts, type Cost, CREDITS_PER_USD } from "./cost.js";
import { cleanCommand } from "./job-log.js";
import type { Review } from "./review.js";
import type { TestResults } from "./test-report.js";

/** What the `judge` job leaves for the next round. */
export const ROUND_FILE = "round.json";
/** Where a later round finds that file, and the patch of the round before it. */
export const BEFORE = "before";
/** Below this part of the whole budget, a round could only waste the money. */
const SMALLEST = 0.1;
/** Characters for the names of tests in one finding. */
const MAX_NAMES = 20_000;

export const roundSchema = z.strictObject({
  /** Dollars for this round and all later ones, with their reviews. */
  left: z.number().positive(),
  /** Only what must still be solved. Names of tests and text of a model, so untrusted. */
  findings: z
    .array(
      z
        .string()
        .min(1)
        .max(MAX_NAMES + 2_000),
    )
    .min(1)
    .max(100),
});
export type Round = z.infer<typeof roundSchema>;

/** The limit of an agent in dollars. Without one, more rounds would have no common limit. */
export function dollarsOf(agent: Config["agent"]): number | undefined {
  if (agent.runtime === "claude-code") return agent.max_usd;
  return agent.runtime === "copilot" ? agent.max_credits / CREDITS_PER_USD : undefined;
}
/** Copilot CLI takes no lower limit. */
export const FEWEST_CREDITS = 30;

/** All rounds share it. The first one gets what a run without rounds may cost. */
export const budgetOf = (maxUsd: number, review: boolean) => (review ? 2 * maxUsd : maxUsd);

/** What the agent may cost in a round. Its review may cost the same. */
export const shareOf = (left: number, review: boolean) => (review ? left / 2 : left);

/**
 * The tests and checks that failed, and the criteria that the reviewer did not accept. With `clean`,
 * also why they failed. Tests that say the same are one finding.
 */
export function findingsOf(
  results: TestResults | undefined,
  review: Review | undefined,
  clean?: (message: string) => string,
): string[] {
  const tests = results && "report" in results ? results.report.tests : [];
  const failed = tests
    .filter(({ status }) => status === "failed")
    .map(({ name, message }) => ({
      name: name.slice(0, 500),
      message: (clean && message && clean(message)) || "",
    }));
  // Without a report nobody knows which tests failed, but the agent can still read what they said.
  const lost = results && "problem" in results ? results.message : undefined;
  const what =
    results && "problem" in results && results.problem === "install_failed"
      ? "The install command failed, so no test ran."
      : "The test command failed, and its results cannot be read.";
  const output = lost && clean ? clean(lost) : undefined;
  const verdicts = review && "verdicts" in review.result ? review.result.verdicts : [];
  return [
    // First, because the next round gets only the first findings, and one check can explain many.
    ...(results?.checks ?? []).flatMap(({ command, status, message }) => {
      if (status !== "failed") return [];
      const said = clean && message && cleanCommand(message);
      return [`This command failed: ${command}${said ? `\nIts output ends with: ${said}` : ""}`];
    }),
    ...(output ? [`${what} Its output ends with: ${output}`] : []),
    ...[...Map.groupBy(failed, (one) => one.message || one)].map(([, same]) => testFinding(same)),
    ...verdicts.flatMap(({ id, verdict, reason }) =>
      verdict === "not_accepted" ? [`The reviewer did not accept ${id}: ${reason}`] : [],
    ),
  ];
}

function testFinding(tests: { name: string; message: string }[]): string {
  const [first = { name: "", message: "" }] = tests;
  if (!first.message) return `This test failed: ${first.name}`;
  if (tests.length === 1) return `This test failed: ${first.name}\nIt said: ${first.message}`;
  const names: string[] = [];
  let left = MAX_NAMES;
  for (const { name } of tests) {
    left -= name.length + 3;
    if (left < 0) break;
    names.push(name);
  }
  const more = tests.length - names.length;
  return [
    `These ${tests.length} tests failed and said the same: ${first.message}`,
    ...names.map((name) => `- ${name}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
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
  /** What a round needs at least, when its agent takes no lower limit. */
  least?: number;
};

/**
 * The next round, or `undefined` when a person has to look now. "too_little" when only the money for
 * a stronger round is missing: it needs at least what this round cost.
 */
export function nextRound(judged: Judged): Round | "too_little" | undefined {
  const { budget, left, costs, findings, stronger = false, least = 0 } = judged;
  const { usd, whole } = addCosts(costs);
  // When nobody knows the whole cost, it could have been all of it.
  const rest = whole ? left - usd : 0;
  if (findings.length === 0 || !whole) return undefined;
  if (stronger && rest < Math.max(usd, budget * SMALLEST)) return "too_little";
  // Sums of dollars are not exact, and a tenth of a cent is no reason to stop.
  if (rest < Math.max(budget * SMALLEST, least - 0.001)) return undefined;
  return { left: rest, findings: findings.slice(0, 100) };
}
