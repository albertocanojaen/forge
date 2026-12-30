import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Runtime } from "../core/config.js";
import { addCosts, type Cost, costText } from "../core/cost.js";
import type { CriterionResult } from "../core/criteria.js";
import type { Environment } from "../core/environment.js";
import { type ExecutionState, stateOf } from "../core/execution.js";
import { type Grant, grantFor, resolveMode } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { localSteps, type RunStep } from "../core/run-steps.js";
import { capacityOf } from "../core/turns.js";
import { plain, type Run } from "../daemon/run.js";
import type { Service } from "../daemon/service.js";
import type { Api } from "../github/api.js";
import type { Changed } from "../github/session.js";
import { readRun } from "../github/starter.js";
import { readStories } from "../github/stories.js";
import { ghToken } from "../server/login.js";
import type { RepoList } from "../server/repo-list.js";
import {
  type AdmissionGitHub,
  type Admitted,
  admitLocal,
  createAdmissionGitHub,
} from "./admission.js";
import { loadCandidate } from "./candidate.js";
import { changesOf } from "./changes.js";
import { type Entry, type Journal, openJournal, unfinished } from "./journal.js";
import { thisMachine } from "./places.js";
import { localProof } from "./proof.js";
import { type Publisher, publisherOf, publishRun, verifyInCi } from "./publish.js";
import { type Check, checkComputer, requireAll, requireEnvironment } from "./readiness.js";
import { readStory } from "./record.js";
import { cancelRun, isBusy, reconcile, revoke } from "./recovery.js";
import { asksReview } from "./review.js";
import { keepCommit } from "./source.js";
import { claimStory, limitOf, sameStory } from "./start.js";
import { LIMITS } from "./verify.js";
import { workspaceOf } from "./workspace.js";

export type DeskOptions = {
  api: Api;
  run: Run;
  data: string;
  environment: NodeJS.ProcessEnv;
  repos: Pick<RepoList, "grants" | "setGrant" | "groupOf">;
  service: Pick<Service, "state">;
  now?: () => number;
  /** Only for tests. */
  check?: () => Promise<Check[]>;
  token?: () => Promise<string>;
  github?: (repo: string) => Promise<AdmissionGitHub>;
  publisher?: (repo: string) => Promise<Publisher>;
  urlOf?: (repo: string) => string;
  wait?: (ms: number) => Promise<unknown>;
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
  /** The pull request that it opened. */
  pull?: number | undefined;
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

/** All that a person has to see before a story starts here. */
export type LocalPlan = {
  issue: number;
  title: string;
  criteria: string[];
  /** The branch and its commit that the agent starts from. */
  base: string;
  sha: string;
  agent: { runtime: Runtime; model: string };
  /** Dollars for all rounds and reviews of this run together. */
  limit: number;
  minutes: number;
  /** What proves the work, and what it runs with. */
  commands: string[];
  tools: string;
  isReviewed: boolean;
  /** Of all this and of the exact text of the issue. */
  digest: string;
};
/** `normal` when the repo has no drafts, and the person has to say yes to a normal pull request. */
export type Published = { pull: number; ci?: string; problem?: string } | { normal: true };

/** All that the page says about one run. The patch and the proof come from files that Forge checks. */
export type LocalDetail = LocalRun & {
  steps: RunStep[];
  baseSha: string;
  /** What a person can do now. */
  can: { cancel: boolean; retry: boolean; publish: boolean };
  /** The SHA-256 of the patch, and what it changes. */
  patch?: { sha256: string; changed: Changed } | undefined;
  proof?:
    | {
        criteria: CriterionResult[];
        /** What the tests ran with. */
        fingerprint: string | undefined;
        /** Why this is no complete proof. */
        missing: string[];
        /** What a second agent said, which can be wrong too. */
        verdicts: { id: string; isAccepted: boolean; reason: string }[];
      }
    | undefined;
  /** The run in CI that tests the published commit. */
  ci?: string | undefined;
};

/** The digests of the text that a person read, and of the plan that they saw. */
export type Seen = { text: string; plan: string };

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function planOf({ workItem, baseBranch, config, textDigest }: Admitted, tools: Environment) {
  const { agent, app, review } = config;
  const { node, manager } = tools;
  const plan: Omit<LocalPlan, "digest"> = {
    ...{ issue: workItem.issue, title: workItem.title, base: baseBranch, sha: workItem.baseSha },
    criteria: workItem.criteria.map(({ id }) => id),
    agent: { runtime: agent.runtime, model: agent.model },
    ...{ limit: limitOf(config), minutes: agent.timeout_minutes },
    commands: [app.install, app.test, ...app.checks],
    tools: `Node ${node}, ${manager.name} ${manager.version}`,
    isReviewed: review !== false,
  };
  const digest = createHash("sha256")
    .update(JSON.stringify([plan, textDigest]))
    .digest("hex");
  return { ...plan, digest };
}

/** What local runs of these repos cost since a time. The number of a run is the time of its start. */
export function spentHere(entries: Entry[], repos: string[], since: number): Cost {
  const own = entries.filter(
    ({ execution }) =>
      execution.run >= since && repos.some((repo) => isSame(repo, execution.repository)),
  );
  return addCosts(own.map(({ budget }) => ({ usd: budget.spent, whole: budget.whole })));
}

/** The repos of the runs that a worker works on now, one for each run. */
export const workingHere = (journal: Pick<Journal, "runs" | "isAlive">): string[] =>
  journal
    .runs()
    .filter((entry) => isBusy(entry) && !isQueued(entry) && journal.isAlive(entry))
    .map(({ execution }) => execution.repository);
const isQueued = ({ execution }: Entry) => stateOf(execution) === "queued";
/** How many of them are of these repos. */
export const countHere = (journal: Pick<Journal, "runs" | "isAlive">, repos: string[]): number =>
  workingHere(journal).filter((one) => repos.some((repo) => isSame(repo, one))).length;

export type LocalDesk = ReturnType<typeof createLocalDesk>;

/** The local runs, for the page. It starts no agent itself: the service does that. */
export function createLocalDesk(options: DeskOptions) {
  const { api, run, data, environment, repos, service, now = Date.now } = options;
  const { token = ghToken, publisher = publisherOf, wait = sleep } = options;
  const check = options.check ?? (() => checkComputer({ run, data, environment, by: "service" }));
  const journal = () => openJournal({ data, now });
  const gitHub =
    options.github ??
    (async (repo: string) => createAdmissionGitHub({ api, repo, token: await token() }));

  /** A run of this repo. The number of another one is as good as none. */
  function own(repo: string, id: number) {
    const all = journal();
    const entry = all.read(id);
    if (entry && isSame(entry.execution.repository, repo)) return { all, entry };
    throw new ExplainedError(`${repo} has no run ${id} on this computer. Reload the page.`);
  }
  async function requireReady(): Promise<void> {
    if ((await service.state()).state !== "running") {
      throw new ExplainedError(
        "The service of Forge does not run, and it does the work here. Start it on the page Background, or run `forge daemon start`.",
      );
    }
    requireAll(await check());
  }

  async function prepare(repo: string, issue: number) {
    repos.groupOf(repo); // Says it when the repo is not in the list.
    const github = await gitHub(repo);
    const admission = await admitLocal({ github, repo, issue, grants: repos.grants() });
    if (!admission.allowed) throw new ExplainedError(admission.reason);
    const { story } = admission;
    const inCi = (await readStories(api, repo)).find(({ number }) => number === issue);
    if (inCi?.state === "running" || inCi?.state === "waiting") {
      throw new ExplainedError(
        `A run in CI works on #${issue} now. Wait for it, or stop it there.`,
      );
    }
    const { baseSha: sha } = story.workItem;
    const url = options.urlOf?.(repo);
    const clone = await keepCommit({ data, repo, sha, url, token: await token() });
    const plan = planOf(story, requireEnvironment(data, clone, sha));
    return { github, story, clone, plan };
  }

  /** What the files of a run say. Without them, or when somebody changed them, it is nothing. */
  function filesOf({ execution }: Entry) {
    const workspace = workspaceOf(data, execution);
    const state = stateOf(execution);
    let [patch, proof, isReviewed]: [LocalDetail["patch"], LocalDetail["proof"], boolean] = [
      undefined,
      undefined,
      false,
    ];
    try {
      isReviewed = asksReview(workspace, execution);
      // While the agent works, there is only the patch of the round before.
      if (state === "implementing") return { patch, proof, isReviewed };
      const loaded = loadCandidate(workspace, execution);
      patch = { sha256: loaded.candidate.patch.sha256, changed: changesOf(loaded) };
      if (["verified", "reviewing", "publishing", "published"].includes(state)) {
        const { criteria, evidence, missing, review } = localProof(workspace, execution);
        const verdicts = review && "verdicts" in review.result ? review.result.verdicts : [];
        proof = {
          ...{ criteria, missing: missing.map(plain), fingerprint: evidence?.fingerprint },
          verdicts: verdicts.map(({ id, verdict, reason }) => ({
            ...{ id, isAccepted: verdict === "accepted", reason: plain(reason) },
          })),
        };
      }
    } catch (error) {
      if (!(error instanceof ExplainedError) && !isMissing(error)) throw error;
    }
    return { patch, proof, isReviewed };
  }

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
      pull: entry.publication?.pull,
      reason: reason && plain(reason).slice(0, 2_000),
    };
  }

  return {
    async look(repo: string): Promise<LocalState> {
      const grant = grantFor(repos.grants(), repo);
      const [computer, { state }, base] = await Promise.all([
        check(),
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
      const needs = "max_usd" in agent ? limitOf(base.config) : undefined;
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

    /** Looks at everything again, and starts nothing. */
    plan: async (repo: string, issue: number): Promise<LocalPlan> =>
      (await prepare(repo, issue)).plan,
    /** Hands a story to the service, only when it is still what the person saw. */
    async start(repo: string, issue: number, seen: Seen): Promise<{ run: number }> {
      await requireReady();
      const { github, story, clone, plan } = await prepare(repo, issue);
      if (plan.digest !== seen.plan || story.textDigest !== seen.text) {
        throw new ExplainedError(
          "The story, its branch or forge.yml changed after you read it, so nothing started. Read it again.",
        );
      }
      const lease = await claimStory({ github, journal: journal(), story, clone, by: "service" });
      lease.handOver();
      return { run: lease.run };
    },
    async cancel(repo: string, id: number): Promise<void> {
      const { all, entry } = own(repo, id);
      if (!unfinished(entry)) {
        throw new ExplainedError(
          `Run ${id} is "${stateOf(entry.execution)}" already, so there is nothing to stop.`,
        );
      }
      await cancelRun({ run, journal: all, id });
    },
    /** Lets the service work again after a stop in the middle. Only a person can pay for that. */
    async retry(repo: string, id: number): Promise<void> {
      const { all } = own(repo, id);
      await reconcile({ run, journal: all });
      const { entry } = own(repo, id);
      const state = stateOf(entry.execution);
      if (state !== "interrupted") {
        throw new ExplainedError(
          unfinished(entry)
            ? `Run ${id} is "${state}". Only a run that was interrupted can go on.`
            : `Run ${id} is over, as "${state}". Start the story again from the backlog.`,
        );
      }
      await requireReady();
      const { baseSha: sha } = entry.execution;
      await sameStory({ github: await gitHub(repo), grants: repos.grants(), entry });
      const url = options.urlOf?.(repo);
      const clone = await keepCommit({ data, repo, sha, url, token: await token() });
      const lease = all.resume(id);
      lease.again({ by: "service", clone });
      lease.handOver();
    },
    /** `patch` is the SHA-256 of what the person read. With another one, nothing is sent. */
    async publish(
      repo: string,
      id: number,
      { patch, normal = false }: { patch: string; normal?: boolean | undefined },
    ): Promise<Published> {
      const { all, entry } = own(repo, id);
      const { execution } = entry;
      const state = stateOf(execution);
      if (state !== "verified" && state !== "publishing" && state !== "published") {
        throw new ExplainedError(
          `Run ${id} is "${state}". Only a run whose tests ran can be published.`,
        );
      }
      const workspace = workspaceOf(data, execution);
      if (loadCandidate(workspace, execution).candidate.patch.sha256 !== patch) {
        throw new ExplainedError(
          "The patch is not the one that you read, so nothing was published. Reload the page and read it again.",
        );
      }
      const to = await publisher(repo);
      const github = await gitHub(repo);
      const lease = all.resume(id);
      try {
        let asked = false;
        if (state !== "published") {
          const ask = async () => {
            asked = true;
            return normal;
          };
          const input = { ...to, lease, workspace, approved: patch, github, ask };
          try {
            await publishRun({ ...input, grants: repos.grants() });
          } catch (error) {
            if (asked && !normal) return { normal: true };
            throw error;
          }
        }
        const pull = lease.entry().publication?.pull ?? 0;
        try {
          const ci = await verifyInCi(lease, to.api, wait);
          return { pull, ...(ci && { ci: ci.url }) };
        } catch (error) {
          // The pull request is there, whatever CI says.
          if (error instanceof ExplainedError) return { pull, problem: error.message };
          throw error;
        }
      } finally {
        lease.release();
      }
    },

    /** The newest first. */
    runs(repo: string): LocalRun[] {
      const all = journal();
      return all
        .runs()
        .filter(({ execution }) => isSame(execution.repository, repo))
        .map((entry) => show(entry, all.isAlive(entry)));
    },
    detail(repo: string, id: number): LocalDetail {
      const { all, entry } = own(repo, id);
      const shown = show(entry, all.isAlive(entry));
      const { isLeft, state } = shown;
      const { patch, proof, isReviewed } = filesOf(entry);
      const { execution, publication } = entry;
      return {
        ...shown,
        ...{ patch, proof, baseSha: execution.baseSha, ci: publication?.verification?.url },
        steps: localSteps(execution, { now: now(), isReviewed, isLeft }),
        can: {
          cancel: unfinished(entry),
          retry: state === "interrupted" || (state === "implementing" && isLeft),
          publish: patch !== undefined && (state === "verified" || state === "publishing"),
        },
      };
    },
    /** For the budget of a workspace, next to what its runs in CI cost. */
    /** How many runs fit in this computer at once. */
    room: (): number => capacityOf(thisMachine(), LIMITS),
    working: (names: string[]): number => countHere(journal(), names),
    spent: (names: string[], since: number): Cost => spentHere(journal().runs(), names, since),
  };
}
