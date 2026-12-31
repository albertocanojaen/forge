import { addCosts, type Cost } from "./cost.js";
import type { PastStory } from "./history.js";
import type { RunRecord } from "./run-record.js";

/** With fewer finished stories, a rate would say more about luck than about the work. */
export const ENOUGH = 5;

/** What counts of a story. The rest, such as its title, is not needed for a number. */
export type CountedStory = Pick<PastStory, "kind" | "state" | "costs" | "records" | "outside">;

export type Summary = {
  stories: number;
  /** Merged, or closed without a merge. */
  finished: number;
  merged: number;
  /** Of all runs of all these stories, also failed ones and those of open and dropped stories. */
  cost: Cost;
  /** If Forge finished enough stories. Without that, there is no rate below. */
  enough: boolean;
  /** `cost` divided by the merged stories that Forge built. The others would make it too low. */
  costOfMerged: Cost | null;
  /** Finished stories whose criteria were all proven in the first round, of those where it is known. */
  firstRound: { proven: number; of: number } | null;
  /** How often an agent worked on a finished story, on average. */
  rounds: number | null;
};
export type Group = Summary & { name: string };

export function summarize(stories: CountedStory[]): Summary {
  const finished = stories.filter(({ state }) => state === "merged" || state === "closed");
  const merged = finished.filter(({ state }) => state === "merged").length;
  const cost = addCosts(stories.flatMap(({ costs }) => costs));
  const known = finished.flatMap((story) => {
    const rounds = roundsOf(story);
    return rounds ? [rounds] : [];
  });
  const built = finished.filter(({ outside }) => !outside);
  const mergedByForge = built.filter(({ state }) => state === "merged").length;
  const enough = built.length >= ENOUGH;
  const enoughKnown = known.length >= ENOUGH;
  return {
    ...{ stories: stories.length, finished: finished.length, merged, cost, enough },
    costOfMerged: enough && mergedByForge > 0 ? { ...cost, usd: cost.usd / mergedByForge } : null,
    firstRound: enoughKnown
      ? { proven: known.filter(([first]) => first && isProven(first)).length, of: known.length }
      : null,
    rounds: enoughKnown
      ? known.reduce((sum, rounds) => sum + rounds.length, 0) / known.length
      : null,
  };
}

/** All rounds of work on a story, or `undefined` when a run from before the records is missing. */
function roundsOf({ costs, records }: CountedStory): RunRecord[] | undefined {
  const work = records.filter(({ job, status }) => job === "implement" && status !== "asked");
  return work.length > 0 && isWhole({ costs, records }) ? work : undefined;
}

const isProven = ({ proven, criteria }: RunRecord) =>
  criteria !== null && criteria > 0 && proven === criteria;

/** If every attempt that cost something said who did the work. */
const isWhole = ({ costs, records }: Pick<CountedStory, "costs" | "records">) =>
  costs.every(
    ({ run, attempt, usd, whole }) =>
      (usd === 0 && whole) || records.some((one) => one.run === run && one.attempt === attempt),
  );

export const byKind = (stories: CountedStory[]) => groupBy(stories, ({ kind }) => kind);

/** By who wrote the code. The model of a review is not a part of it. */
export const byModel = (stories: CountedStory[]) =>
  groupBy(stories, (story) => {
    if (story.outside) return "without Forge";
    const names = new Set(
      story.records
        .filter(({ job }) => job === "implement")
        .map(({ used }) => (used?.model ? `${used.runtime}/${used.model}` : "unknown")),
    );
    if (!isWhole(story) || names.size === 0) names.add("unknown");
    const [name = "unknown"] = names;
    return names.size === 1 ? name : "several";
  });

/** The largest group first, and the same order each time. */
function groupBy(stories: CountedStory[], nameOf: (story: CountedStory) => string): Group[] {
  return [...Map.groupBy(stories, nameOf)]
    .map(([name, group]) => ({ name, ...summarize(group) }))
    .sort((a, b) => b.merged - a.merged || (a.name < b.name ? -1 : 1));
}
