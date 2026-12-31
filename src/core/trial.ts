import { isDeepStrictEqual } from "node:util";
import type { Budget } from "./budget.js";
import type { Config } from "./config.js";
import type { Try } from "./experience.js";
import type { PastStory } from "./history.js";
import { type Choice, isSafe, type RoutedStory, tryCheaper } from "./route.js";
import { parseWorkItem, WorkItemError } from "./work-item.js";

/** Of so many safe stories in a row, at most one is a trial. */
const ONE_OF = 10;
/** From here on, less than a fifth of the budget of a month is left, and there are no trials. */
const MOST_SPENT = 0.8;

export type TrialInput = {
  story: RoutedStory;
  /** The `forge.yml` of the base branch. Without its line about trials, there are none. */
  config: Config;
  tries: Try[];
  /** With what the story starts when it is no trial. */
  usual: Choice["setup"];
  /** The stories of this repo, or `undefined` when nobody knows them. */
  past: PastStory[] | undefined;
  /** Missing when the workspace has no limit for a month. */
  budget: Budget | undefined;
};

/**
 * A cheaper setup to learn from, or `undefined` when the story starts as usual. A later round has the
 * setup that is usual there.
 */
export function trialOf(input: TrialInput): Choice | undefined {
  const { story, config, tries, usual, past, budget } = input;
  if (!config.forgedev?.trials || !past) return undefined;
  if (budget && budget.part > MOST_SPENT) return undefined;
  const choice = tryCheaper(story, config, tries);
  if (!choice || isDeepStrictEqual(choice.setup.agent, usual.agent)) return undefined;
  const last = past
    .filter((one) => one.startedAt)
    .sort((a, b) => Date.parse(b.startedAt ?? "") - Date.parse(a.startedAt ?? ""))
    .filter((one) => wasSafe(one, config))
    .slice(0, ONE_OF - 1);
  return last.some(mayBeTrial) ? undefined : choice;
}

/** A run that goes on does not say yet who chose its setup, so it counts as a trial until then. */
function mayBeTrial({ state, records }: PastStory): boolean {
  if (records.some(({ by }) => by === "trial")) return true;
  return records.length === 0 && (state === "running" || state === "waiting");
}

function wasSafe({ number, title, body = "", kind }: PastStory, config: Config): boolean {
  try {
    const item = parseWorkItem({ issue: number, title, body, baseSha: "0".repeat(40) });
    return isSafe({ ...item, kind }, config);
  } catch (error) {
    if (error instanceof WorkItemError) return false;
    throw error;
  }
}
