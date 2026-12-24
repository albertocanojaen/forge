import { z } from "zod";

/** What a person agreed to when they switched it on for a repo. */
export const autopilotSchema = z.strictObject({
  repo: z.string(),
  /** The milestone whose stories it starts, in the order of their numbers. */
  goal: z.string().min(1),
  /** Dollars, or credits when the agent of the repo is Copilot. For the last 24 hours. */
  max_per_day: z.number().positive().max(10_000),
  max_open_pulls: z.int().min(1).max(50),
  /** When a person started it. Failures before it do not count. */
  since: z.iso.datetime(),
  /** Two runs failed in a row. Only a person removes this. */
  stopped: z.boolean().default(false),
  /** Stories of people without write access, with the text that a person approved. */
  approved: z.array(z.strictObject({ number: z.int().positive(), digest: z.string() })).default([]),
});
export type Autopilot = z.infer<typeof autopilotSchema>;

export type AutopilotRun = {
  /** The newest attempt began then. */
  startedAt: string;
  /** Every new attempt spends again. */
  attempts: number;
  ended: boolean;
  good: boolean;
  /** Of the newest attempt, or nothing when Forge does not know it. */
  cost?: number | undefined;
};

const DAY_MS = 24 * 60 * 60 * 1_000;
export const dayBefore = (now: number) => now - DAY_MS;

/** What the runs of the last 24 hours cost. Without a known cost, a run counts as its full limit. */
export function spentIn(runs: AutopilotRun[], limit: number, now: number): number {
  return runs
    .filter(({ startedAt }) => Date.parse(startedAt) > dayBefore(now))
    .reduce((sum, { cost, attempts }) => sum + (cost ?? limit) + (attempts - 1) * limit, 0);
}

/** If two runs one after the other failed since a person started it. */
export function failedTwice(runs: AutopilotRun[], since: string): boolean {
  const ended = runs
    .filter(({ ended, startedAt }) => ended && Date.parse(startedAt) >= Date.parse(since))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return ended.some(({ good }, i) => !good && ended[i - 1]?.good === false);
}

/** The amount in a proof, such as "about $0.42". */
export function dollarsIn(cost: string): number | undefined {
  const [, amount] = /^about \$(\d+(?:\.\d+)?)$/.exec(cost) ?? [];
  return amount === undefined ? undefined : Number(amount);
}
