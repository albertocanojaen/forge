import { availableParallelism, freemem, totalmem } from "node:os";
import { ExplainedError } from "../core/failure.js";
import type { Machine } from "../core/turns.js";
import type { Api } from "../github/api.js";
import { readBudget, type SpentHere } from "../github/budget.js";
import type { Group } from "../github/starter.js";

const megabytes = (bytes: number) => Math.floor(bytes / 1_048_576);
export const thisMachine = (): Machine => ({
  ...{ memoryMb: megabytes(totalmem()), freeMb: megabytes(freemem()) },
  cpus: availableParallelism(),
});

/** One look at GitHub is many questions, and the queue asks every few seconds. */
const KEPT_MS = 30_000;

/** The limits of the workspace of a repo, which CI and this computer share. */
export type Places = {
  /**
   * Why no story of a repo may start here now. `here` has the repos of the local runs that go on.
   * Without an answer of GitHub it is also a reason, because the limits could be reached.
   */
  blocked(repo: string, here: string[]): Promise<string | undefined>;
};

export function createPlaces(input: {
  api: Api;
  groupOf: (repo: string) => Group;
  /** The stories that CI works on, or will. */
  working: (repos: string[]) => Promise<Set<string>>;
  spent: SpentHere;
  now?: () => number;
}): Places {
  const { api, groupOf, working, spent, now = Date.now } = input;
  type Seen = { at: number; ci: number; money: string | undefined };
  const last = new Map<string, Seen>();

  async function look(group: Group): Promise<Seen> {
    const key = JSON.stringify([group.repos, group.budget]);
    const old = last.get(key);
    if (old && now() - old.at < KEPT_MS) return old;
    const [busy, budget] = await Promise.all([
      working(group.repos),
      readBudget(api, group, now(), spent),
    ]);
    const money =
      budget?.state === "spent"
        ? `The budget of ${budget.group} for this month is spent: ${budget.spent} of ${budget.limit}. Raise it in the workspace.`
        : undefined;
    const seen = { at: now(), ci: busy.size, money };
    last.set(key, seen);
    return seen;
  }

  return {
    async blocked(repo, here) {
      let group: Group;
      try {
        group = groupOf(repo);
      } catch (error) {
        // `forge local queue` also takes a repo that is not on the local page. It has no workspace.
        if (error instanceof ExplainedError) return undefined;
        throw error;
      }
      const own = group.repos.map((one) => one.toLowerCase());
      const count = here.filter((one) => own.includes(one.toLowerCase())).length;
      let seen: Seen;
      try {
        seen = await look(group);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return `Nobody knows how many runs go on in CI, so nothing starts here. ${why}`;
      }
      if (seen.money) return seen.money;
      if (seen.ci + count < group.parallel) return undefined;
      const name = group.name ? `The workspace ${group.name}` : "This repo";
      return `${name} has all of its ${group.parallel} runs going on, in CI and here. This one starts when one of them ends.`;
    },
  };
}
