import { addCosts, type Cost } from "./cost.js";
import type { Story } from "./stories.js";

/** A story with the time from its first run to the merge. `null` when it is not merged. */
export type PastStory = Story & {
  msToMerge: number | null;
  /** The text of the issue as it is now. */
  body?: string | undefined;
  /** When its first run started, and when it was merged or closed. Missing when nobody knows. */
  startedAt?: string | undefined;
  finishedAt?: string | undefined;
};

export type History = {
  stories: PastStory[];
  /** `false` when GitHub had more than Forge read, so sums are too low. */
  complete: boolean;
};

/** What one agent and model cost. Both are `null` for runs that did not say it. */
export type SetupCost = { runtime: string | null; model: string | null } & Cost;

/**
 * Splits the cost of a story by who did the work. An attempt without records still counts, as an
 * unknown model, so the parts always add up to the whole.
 */
export function costBySetup({ costs, records }: Pick<Story, "costs" | "records">): SetupCost[] {
  const known = new Set(records.map(({ run, attempt }) => `${run}/${attempt}`));
  const parts = [
    ...records.map(({ used, usd, whole }) => ({
      ...{ runtime: used?.runtime ?? null, model: used?.model ?? null, usd, whole },
    })),
    ...costs
      .filter(({ run, attempt }) => !known.has(`${run}/${attempt}`))
      .map(({ usd, whole }) => ({ runtime: null, model: null, usd, whole })),
  ];
  const groups = Map.groupBy(parts, ({ runtime, model }) => `${runtime} ${model}`);
  return [...groups.values()].flatMap((group) =>
    group[0] ? [{ runtime: group[0].runtime, model: group[0].model, ...addCosts(group) }] : [],
  );
}
