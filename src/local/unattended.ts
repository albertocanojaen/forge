import { stateOf } from "../core/execution.js";
import { grantFor } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import {
  failedTwiceHere,
  hasWorked,
  type PaidRun,
  spentToday,
  type Unattended,
} from "../core/unattended.js";
import type { Api } from "../github/api.js";
import { digestOf } from "../github/starter.js";
import { ghToken } from "../server/login.js";
import type { RepoList } from "../server/repo-list.js";
import { type AdmissionGitHub, createAdmissionGitHub } from "./admission.js";
import { drillProblem } from "./drill.js";
import { type Entry, type Journal, openJournal } from "./journal.js";
import { localProof } from "./proof.js";
import { limitOf, type Prepared, prepareStory } from "./start.js";
import { workspaceOf } from "./workspace.js";

const FAILED =
  "Two runs failed one after the other. Look at them, correct the stories, and start it again.";
const dollars = (amount: number) => `$${amount.toFixed(2)}`;

/** What happens next by itself, or why nothing does. */
export type NextHere = { next?: Prepared; why?: string; stopped?: boolean };

function paidRuns(data: string, entries: Entry[], repo: string): PaidRun[] {
  return entries
    .filter(({ execution }) => execution.repository.toLowerCase() === repo.toLowerCase())
    .map(({ execution, budget, records }) => {
      let isUnproven = false;
      if (["verified", "published"].includes(stateOf(execution))) {
        try {
          const { criteria } = localProof(workspaceOf(data, execution), execution);
          isUnproven = criteria.some(({ status }) => status !== "proven");
        } catch {
          // Its files are deleted after some days, and then nobody can say it any more.
        }
      }
      const last = records?.findLast(({ job }) => job === "implement");
      return { execution, budget, isUnproven, asked: last?.status === "asked" };
    });
}

/**
 * The story that may start here without a new question, or why there is none. Only the exact text that
 * a person approved on this computer counts. What nobody can say for sure is a no.
 */
async function nextHere(input: {
  settings: Unattended;
  data: string;
  journal: Pick<Journal, "runs">;
  now: number;
  /** All checks of a start by a person. It rejects with the reason when the story may not start. */
  prepare: (repo: string, issue: number) => Promise<Prepared>;
}): Promise<NextHere> {
  const { settings, data, journal, now, prepare } = input;
  const { repo, max_per_day, since, approved } = settings;
  if (settings.stopped) return { why: FAILED, stopped: true };
  const runs = paidRuns(data, journal.runs(), repo);
  if (failedTwiceHere(runs, since)) return { why: FAILED, stopped: true };
  const busy = runs.find(({ execution }) =>
    ["queued", "implementing", "verifying", "reviewing"].includes(stateOf(execution)),
  )?.execution;
  if (busy) return { why: `Run ${busy.run} works on #${busy.issue}. The next one waits for it.` };

  // One approval starts a story once. After that, only a person can want it again.
  const left = approved.filter(
    ({ number, at }) =>
      !runs.some(
        ({ execution }) =>
          execution.issue === number && execution.run >= Date.parse(at) && hasWorked(execution),
      ),
  );
  if (left.length === 0) return { why: "Every story that you approved had its run." };
  const spent = spentToday(runs, now);
  if (spent >= max_per_day) {
    return {
      why: `The local runs of the last 24 hours count as ${dollars(spent)}, and your limit is ${dollars(max_per_day)} for a day.`,
    };
  }
  let first: string | undefined;
  for (const { number, digest } of left) {
    try {
      const next = await prepare(repo, number);
      if (next.story.textDigest !== digest) {
        throw new ExplainedError("Its text changed after you approved it. Read it again.");
      }
      const limit = limitOf(next.story.config);
      // One cent of rounding must not stop a day that fits exactly.
      if (spent + limit > max_per_day + 0.001) {
        throw new ExplainedError(
          `The local runs of the last 24 hours count as ${dollars(spent)}, and this one can cost ${dollars(limit)}. Together that is more than your limit of ${dollars(max_per_day)} for a day.`,
        );
      }
      return { next };
    } catch (error) {
      if (!(error instanceof ExplainedError)) throw error;
      first ??= `#${number} waits. ${error.message}`;
    }
  }
  return { ...(first && { why: first }) };
}

export type UnattendedOptions = {
  api: Api;
  data: string;
  version: string;
  repos: Pick<RepoList, "autopilots" | "grants" | "groupOf" | "setUnattended" | "unattended">;
  now?: () => number;
  /** Only for tests. */
  github?: (repo: string) => Promise<AdmissionGitHub>;
  token?: () => Promise<string>;
  urlOf?: (repo: string) => string;
};
/** What the page shows for one repo. */
export type UnattendedState = {
  settings?: Unattended | undefined;
  /** Why it cannot be on now, such as a drill that failed. */
  problem?: string | undefined;
  next?: { number: number; title: string } | undefined;
  why?: string | undefined;
};
export type UnattendedHere = ReturnType<typeof createUnattended>;

/** The starts by itself on this computer. The service asks for the next one, and the page changes it. */
export function createUnattended(options: UnattendedOptions) {
  const { api, data, version, repos, now = Date.now, token = ghToken } = options;
  const gitHub =
    options.github ??
    (async (repo: string) => createAdmissionGitHub({ api, repo, token: await token() }));
  const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const settingsOf = (repo: string) => repos.unattended().find((one) => isSame(one.repo, repo));

  /** Why nothing may start here by itself, whatever the stories are. */
  function problemOf(repo: string): string | undefined {
    if (!grantFor(repos.grants(), repo)) return "Allow this computer for the repo first.";
    if (repos.autopilots().some((one) => isSame(one.repo, repo))) {
      return "Its stories start automatically in CI. Switch that off in the backlog first, so that no story runs twice.";
    }
    return drillProblem(data, version);
  }

  async function next(repo: string): Promise<NextHere> {
    const settings = settingsOf(repo);
    if (!settings) return { why: "It is switched off." };
    const problem = problemOf(repo);
    if (problem && !settings.stopped) return { why: problem };
    return nextHere({
      ...{ settings, data, journal: openJournal({ data, now }), now: now() },
      prepare: async (name, issue) =>
        prepareStory({
          ...{ api, github: await gitHub(name), data, repo: name, issue, grants: repos.grants() },
          ...{ token: await token(), url: options.urlOf?.(name) },
        }),
    });
  }

  return {
    next,
    repos: () => repos.unattended().map(({ repo }) => repo),
    stop: (repo: string) =>
      void repos.setUnattended(repo, (old) => old && { ...old, stopped: true }),
    async state(repo: string): Promise<UnattendedState> {
      const settings = settingsOf(repo);
      const known = { settings, problem: problemOf(repo) };
      if (!settings) return known;
      const { next: found, why } = await next(repo);
      const { issue, title } = found?.story.workItem ?? {};
      return { ...known, why, ...(issue && title && { next: { number: issue, title } }) };
    },
    /** Switches it on, changes the limit, or starts it again after two failures. */
    allow(repo: string, max_per_day: number): void {
      repos.groupOf(repo); // Says it when the repo is not in the list.
      const problem = problemOf(repo);
      if (problem) throw new ExplainedError(problem);
      const since = new Date(now()).toISOString();
      repos.setUnattended(repo, (old) => ({
        ...{ repo, max_per_day, since, stopped: false, approved: old?.approved ?? [] },
      }));
    },
    /** What is ready stays, and waits for the yes of a person to publish it. */
    forbid: (repo: string) => void repos.setUnattended(repo, () => undefined),
    /** Only for the text that the person read. */
    async approve(repo: string, number: number, digest: string): Promise<void> {
      const { open, title, body } = await (await gitHub(repo)).issue(number);
      if (!open || digestOf(title, body) !== digest) {
        throw new ExplainedError(`#${number} changed after you read it. Read it again.`);
      }
      const at = new Date(now()).toISOString();
      repos.setUnattended(repo, (old) => {
        if (!old) throw new ExplainedError("It is switched off for this repo. Switch it on first.");
        const others = old.approved.filter((one) => one.number !== number);
        return { ...old, approved: [...others, { number, digest, at }] };
      });
    },
    disapprove: (repo: string, number: number) =>
      void repos.setUnattended(
        repo,
        (old) => old && { ...old, approved: old.approved.filter((one) => one.number !== number) },
      ),
  };
}
