import { z } from "zod";
import { dayBefore } from "./autopilot.js";
import { type Execution, stateOf } from "./execution.js";

/** What a person agreed to when they let this computer start stories of a repo by itself. */
export const unattendedSchema = z.strictObject({
  repo: z.string(),
  /** Dollars for the local runs of the last 24 hours. */
  max_per_day: z.number().positive().max(10_000),
  /** When a person started it. Failures before it do not count. */
  since: z.iso.datetime(),
  /** Two runs failed in a row. Only a person removes this. */
  stopped: z.boolean().default(false),
  /** The exact texts that a person approved, in the order in which they start. */
  approved: z
    .array(z.strictObject({ number: z.int().positive(), digest: z.string(), at: z.iso.datetime() }))
    .default([]),
});
export type Unattended = z.infer<typeof unattendedSchema>;

/** A run on this computer, with what it may cost. */
export type PaidRun = {
  execution: Execution;
  budget: { limit: number; spent: number; whole: boolean };
  /** Its tests did not prove every criterion. */
  isUnproven: boolean;
  /** The agent wrote no code, because it has questions about the story. */
  asked?: boolean;
};

const lastOf = ({ run, events }: Execution) =>
  events.reduce((last, { at }) => Math.max(last, Date.parse(at)), run);
/** If an agent worked in it. One that was ended before that is as good as none. */
export const hasWorked = ({ events }: Execution) => events.some(({ to }) => to === "implementing");

/**
 * What the runs of the last 24 hours cost. One whose whole cost is not known counts as its full limit.
 * A run counts from its last step, because a later round of an old run also costs money today.
 */
export const spentToday = (runs: PaidRun[], now: number): number =>
  runs
    .filter(({ execution }) => hasWorked(execution) && lastOf(execution) > dayBefore(now))
    .reduce(
      (sum, { budget }) =>
        sum + (budget.whole ? budget.spent : Math.max(budget.limit, budget.spent)),
      0,
    );

/** If two runs one after the other had no good end since a person started it. */
export function failedTwiceHere(runs: PaidRun[], since: string): boolean {
  const bad = runs
    .filter(({ execution }) => hasWorked(execution) && execution.run >= Date.parse(since))
    // A person ended it, or its story waits for an answer. The next one can still go well.
    .filter(({ execution, asked }) => !asked && stateOf(execution) !== "cancelled")
    .sort((a, b) => a.execution.run - b.execution.run)
    .map(({ execution, isUnproven }) =>
      ["verified", "published", "publishing", "reviewing"].includes(stateOf(execution))
        ? isUnproven
        : ["failed", "interrupted", "candidate"].includes(stateOf(execution)),
    );
  return bad.some((isBad, i) => isBad && bad[i - 1] === true);
}
