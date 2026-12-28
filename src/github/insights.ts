import { type Cost, costText } from "../core/cost.js";
import { ExplainedError } from "../core/failure.js";
import type { PastStory } from "../core/history.js";
import {
  byKind,
  byModel,
  type CountedStory,
  type Group,
  type Summary,
  summarize,
} from "../core/insights.js";
import type { Api } from "./api.js";
import { readHistory } from "./history.js";

/** A cost with its words, such as "at least $0.42". The number is only for the length of a bar. */
type Said = { usd: number; text: string };
type Told<T extends Summary> = Omit<T, "cost" | "costOfMerged"> & {
  cost: Said;
  costOfMerged: Said | null;
};
export type Insights = {
  all: Told<Summary>;
  kinds: Told<Group>[];
  models: Told<Group>[];
  /** If a run of these stories said what it cost, or who did it. */
  recorded: boolean;
  /** `false` when GitHub had more than Forge read. */
  complete: boolean;
  /** The repos that could not be read. The numbers are without them. */
  problems: { repo: string; error: string }[];
};

const DAY_MS = 24 * 60 * 60 * 1_000;

/** The stories that changed in the last days, in all these repos together. */
export async function readPast(api: Api, repos: string[], days: number, now: number) {
  const stories: (PastStory & { repo: string })[] = [];
  const problems: Insights["problems"] = [];
  let complete = true;
  const since = new Date(now - days * DAY_MS);
  await Promise.all(
    repos.map(async (repo) => {
      try {
        const history = await readHistory(api, repo, since);
        stories.push(...history.stories.map((story) => ({ ...story, repo })));
        complete &&= history.complete;
      } catch (error) {
        // One repo with a problem must not hide the others.
        if (!(error instanceof ExplainedError)) throw error;
        problems.push({ repo, error: error.message });
      }
    }),
  );
  return { stories, complete, problems };
}

export async function readInsights(
  ...[api, repos, days, now]: Parameters<typeof readPast>
): Promise<Insights> {
  const { stories, complete, problems } = await readPast(api, repos, days, now);
  return insightsOf(stories, complete, problems);
}

/** What became of these stories. A file of `forge export` gives the same numbers. */
export function insightsOf(
  stories: CountedStory[],
  complete: boolean,
  problems: Insights["problems"] = [],
): Insights {
  return {
    all: tell(summarize(stories)),
    kinds: byKind(stories).map(tell),
    models: byModel(stories).map(tell),
    recorded: stories.some(({ costs, records }) => costs.length > 0 || records.length > 0),
    complete,
    problems,
  };
}

const say = (cost: Cost): Said => ({ usd: cost.usd, text: costText(cost) });
const tell = <T extends Summary>(summary: T): Told<T> => ({
  ...summary,
  cost: say(summary.cost),
  costOfMerged: summary.costOfMerged && say(summary.costOfMerged),
});
