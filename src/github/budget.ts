import { type Budget, budgetOfMonth, costSince, monthOf } from "../core/budget.js";
import { addCosts, type Cost } from "../core/cost.js";
import type { Api } from "./api.js";
import { readHistory } from "./history.js";
import { readRunsAfter, withCosts } from "./paid-runs.js";
import type { Group } from "./starter.js";

/** What the runs on this computer cost since a time. GitHub does not know them. */
export type SpentHere = (repos: string[], since: number) => Cost;

/**
 * What the group spent this month, or nothing when it has no budget. Rejects when one of its repos
 * cannot be read, because the rest would look like more money than there is.
 */
export async function readBudget(
  api: Api,
  { name = "", repos, budget }: Group,
  now: number,
  spentHere?: SpentHere,
): Promise<Budget | undefined> {
  if (budget === undefined) return undefined;
  const since = monthOf(now);
  const costs = await Promise.all(repos.map((repo) => costOfRepo(api, repo, since)));
  const here = spentHere ? [spentHere(repos, since)] : [];
  return budgetOfMonth(name, budget, addCosts([...costs, ...here]));
}

async function costOfRepo(api: Api, repo: string, since: number): Promise<Cost> {
  const [{ stories, complete }, runs] = await Promise.all([
    readHistory(api, repo, new Date(since)),
    readRunsAfter(api, repo, since),
  ]);
  const costs = stories.flatMap((story) => story.costs);
  const cost = costSince(withCosts(runs, costs), since);
  return { ...cost, whole: cost.whole && complete };
}
