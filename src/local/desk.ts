import type { Runtime } from "../core/config.js";
import { addCosts, type Cost, costText } from "../core/cost.js";
import { type ExecutionState, stateOf } from "../core/execution.js";
import { type Grant, grantFor, resolveMode } from "../core/execution-policy.js";
import { budgetOf } from "../core/rounds.js";
import { plain, type Run } from "../daemon/run.js";
import type { Service } from "../daemon/service.js";
import type { Api } from "../github/api.js";
import { readRun } from "../github/starter.js";
import type { RepoList } from "../server/repo-list.js";
import { type Entry, openJournal } from "./journal.js";
import { type Check, checkComputer } from "./readiness.js";
import { readStory } from "./record.js";
import { isBusy, revoke } from "./recovery.js";
import { workspaceOf } from "./workspace.js";

export type DeskOptions = {
  api: Api;
  run: Run;
  data: string;
  environment: NodeJS.ProcessEnv;
  repos: Pick<RepoList, "grants" | "setGrant" | "groupOf">;
  service: Pick<Service, "state">;
  now?: () => number;
};

/** If stories of a repo can run on this computer, without the value of any key. */
export type LocalState = {
  /** What the person allowed. Without it, every story runs in CI. */
  grant?: { usd: number; since: string } | undefined;
  agent?: Runtime | undefined;
  /** What a run of this repo may cost, with its review. Missing when its agent has no such limit. */
  needs?: number | undefined;
  checks: Check[];
  /** The service does the work. Without it, a story waits. */
  service: boolean;
};

/** A run of this computer, for the page. What an agent wrote is only in `reason`, as plain text. */
export type LocalRun = {
  run: number;
  issue: number;
  /** Missing until the agent has the story. */
  title?: string | undefined;
  state: ExecutionState;
  /** The process that worked on it is gone, and nobody has said yet how it ends. */
  isLeft: boolean;
  attempt: number;
  round: number;
  startedAt: string;
  changedAt: string;
  cost: string;
  limit: number;
  reason?: string | undefined;
};

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What local runs of these repos cost since a time. The number of a run is the time of its start. */
export function spentHere(entries: Entry[], repos: string[], since: number): Cost {
  const own = entries.filter(
    ({ execution }) =>
      execution.run >= since && repos.some((repo) => isSame(repo, execution.repository)),
  );
  return addCosts(own.map(({ budget }) => ({ usd: budget.spent, whole: budget.whole })));
}

export type LocalDesk = ReturnType<typeof createLocalDesk>;

/** The local runs, for the page. It starts no agent itself: the service does that. */
export function createLocalDesk(options: DeskOptions) {
  const { api, run, data, environment, repos, service, now = Date.now } = options;
  const journal = () => openJournal({ data, now });

  function show(entry: Entry, isAlive: boolean): LocalRun {
    const { execution, budget, reason } = entry;
    const { run: id, issue, attempt, round, events } = execution;
    const startedAt = new Date(id).toISOString();
    let title: string | undefined;
    try {
      title = readStory(workspaceOf(data, execution), execution).title;
    } catch {
      // It has not started, or its files are deleted.
    }
    const state = stateOf(execution);
    return {
      ...{ run: id, issue, title, state, attempt, round, startedAt },
      isLeft: isBusy(entry) && state !== "queued" && !isAlive,
      changedAt: events.at(-1)?.at ?? startedAt,
      cost: costText({ usd: budget.spent, whole: budget.whole }),
      limit: budget.limit,
      reason: reason && plain(reason).slice(0, 2_000),
    };
  }

  return {
    async look(repo: string): Promise<LocalState> {
      const grant = grantFor(repos.grants(), repo);
      const [computer, { state }, base] = await Promise.all([
        checkComputer({ run, data, environment, by: "service" }),
        service.state(),
        readRun(api, repo).catch((error: unknown) => {
          if (error instanceof Error) return error;
          throw error;
        }),
      ]);
      const known = {
        grant: grant && { usd: grant.max_usd, since: grant.since },
        service: state === "running",
      };
      if (base instanceof Error) {
        return { ...known, checks: [{ id: "runtime", problem: base.message }, ...computer] };
      }
      const { agent, review } = base.config;
      const isReviewed = review !== false;
      const needs = "max_usd" in agent ? budgetOf(agent.max_usd, isReviewed) : undefined;
      // Before a person allows it, they can see what else is in the way.
      const asIf: Grant = { repo, modes: ["local"], max_usd: needs ?? 1, since: "" };
      const policy = resolveMode({
        ...{ repo, wanted: "local", agent, review: isReviewed, grants: [grant ?? asIf] },
      });
      const fits: Check = policy.allowed
        ? { id: "runtime", found: `${agent.runtime} can run here` }
        : { id: policy.check, problem: policy.reason };
      return { ...known, agent: agent.runtime, needs, checks: [fits, ...computer] };
    },

    /** Only for this computer, and it starts nothing. */
    allow(repo: string, dollars: number): void {
      repos.groupOf(repo); // Says it when the repo is not in the list.
      const since = new Date(now()).toISOString();
      repos.setGrant(repo, { repo, modes: ["local"], max_usd: dollars, since });
    },
    /** Gives the numbers of the runs that stopped. */
    forbid: (repo: string): Promise<number[]> => revoke({ run, journal: journal(), repos, repo }),

    /** The newest first. */
    runs(repo: string): LocalRun[] {
      const all = journal();
      return all
        .runs()
        .filter(({ execution }) => isSame(execution.repository, repo))
        .map((entry) => show(entry, all.isAlive(entry)));
    },
    /** For the budget of a workspace, next to what its runs in CI cost. */
    spent: (names: string[], since: number): Cost => spentHere(journal().runs(), names, since),
  };
}
