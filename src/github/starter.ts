import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { chooseAgent } from "../core/choose-agent.js";
import { type Config, ConfigError, parseConfig, type Runtime } from "../core/config.js";
import type { Try } from "../core/experience.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { READY_LABEL } from "../core/gate.js";
import { INIT_PATHS } from "../core/init.js";
import { KIND_LABELS, type Kind, kindOf } from "../core/kind.js";
import { chooseSetup } from "../core/route.js";
import { type Runner, runnerIn } from "../core/runner.js";
import { setupProblem, writeStartSetup } from "../core/start-setup.js";
import { trialOf } from "../core/trial.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "../core/work-item.js";
import type { Api } from "./api.js";
import { openBlockers } from "./blockers.js";
import { readBudget, type SpentHere } from "./budget.js";
import { type ForgeSource, forgeSource } from "./checks.js";
import { readBase, readText } from "./repo-files.js";
import { readStories } from "./stories.js";
import {
  type ChosenSetup,
  countedAgents,
  createExperience,
  createVersions,
  limitOf,
  type RepoSetup,
  type RunLimit,
  readyAgents,
  repoSetup,
  type Suggestions,
  suggest,
} from "./suggest.js";

export type { RunLimit };

export type BacklogIssue = {
  number: number;
  title: string;
  url: string;
  /** All of the text, also what GitHub does not show, because the agent works from it. */
  text: string;
  /** Names exactly this title and text, so that nothing else can be started. */
  digest: string;
  criteria: WorkItem["criteria"];
  /** What is missing before a run can start. */
  problem?: string | undefined;
  /** What must be done first, as the issue names it: "#4" or "owner/repo#4". */
  waitsFor: string[];
  /** An earlier run stopped. */
  stopped: boolean;
  /** Who a person wants for it. The page selects it, and a start says who it is. */
  runner?: Runner | undefined;
  /** What ForgeDev would take. Missing when nothing can start here. */
  suggestions?: Suggestions | undefined;
};
export type RepoBacklog = {
  repo: string;
  issues: BacklogIssue[];
  limit?: RunLimit | undefined;
  setup?: RepoSetup | undefined;
  /** Why nothing can start in this repo. */
  error?: string | undefined;
};

/** Repos that share one limit of runs at once. */
export type Group = {
  name?: string | undefined;
  repos: string[];
  parallel: number;
  /** Dollars for the runs of a month, if there is a limit. */
  budget?: number | undefined;
};
export type Backlog = { repos: RepoBacklog[]; parallel: number; working: number };
export type StartRequest = {
  repo: string;
  number: number;
  digest: string;
  /** Instead of the one in `forge.yml`. */
  setup?: ChosenSetup | undefined;
  /** What a person says when the issue does not. */
  kind?: Kind | undefined;
  /** `setup` is the trial that the person saw. */
  trial?: boolean | undefined;
  /** No person looks at this start, so it can be a trial without a question. */
  alone?: boolean | undefined;
};
export type StartResult = { repo: string; number: number; error?: string };

const NEWEST = 50;
const ISSUES = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issues(first: ${NEWEST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number title url body labels(first: 50) { nodes { name } } }
    }
  }
}`;
const issuesSchema = z.object({
  data: z
    .object({
      repository: z
        .object({
          issues: z.object({
            nodes: z.array(
              z.object({
                number: z.int().positive(),
                title: z.string(),
                url: z.url(),
                body: z.string(),
                labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
              }),
            ),
          }),
        })
        .nullable(),
    })
    .nullish(),
});
const issueSchema = z.object({
  state: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  labels: z.array(z.object({ name: z.string() })),
  pull_request: z.unknown().optional(),
});

/** GitHub needs a moment until a new label is in its lists. Until then, this process remembers. */
const REMEMBER_MS = 120_000;

/** Starts and stops runs for a person. A label starts a run, so all checks of the gate still count. */
export function createStarter(input: {
  api: Api;
  now?: () => number;
  /** How many stories of these repos run on this computer. They take the same places. */
  here?: (repos: string[]) => number;
  /** What the runs on this computer cost, for the budget of a workspace. */
  spent?: SpentHere;
}) {
  const { api, now = Date.now, here = () => 0, spent } = input;
  const started = new Map<string, number>();
  const takesChoice = createVersions(api);
  const experience = createExperience(api, now);
  /** What decides about a trial. Without a clear answer of GitHub, there is none. */
  async function trialsNow(repo: string, config: Config, group: Group, isNew = false) {
    if (!config.forgedev?.trials) return undefined;
    try {
      const [past, budget] = await Promise.all([
        experience.past(repo, isNew),
        readBudget(api, group, now(), spent),
      ]);
      // GitHub does not show yet what this process started right now.
      const isStarting = [...started].some(
        ([key, at]) => key.startsWith(`${repo.toLowerCase()}#`) && now() - at <= REMEMBER_MS,
      );
      return isStarting ? undefined : { past, budget };
    } catch {
      return undefined;
    }
  }
  const keyOf = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`;

  /** The stories that a run works on, or will. Rejects when GitHub does not say it for a repo. */
  async function working(repos: string[]): Promise<Set<string>> {
    const found = await Promise.all(
      repos.map(async (repo) =>
        (await readStories(api, repo))
          .filter(({ state }) => state === "running" || state === "waiting")
          .map(({ number }) => keyOf(repo, number)),
      ),
    );
    const places = repos.map((repo) => `${repo.toLowerCase()}#`);
    for (const [key, time] of started) if (now() - time > REMEMBER_MS) started.delete(key);
    const own = [...started.keys()].filter((key) => places.some((place) => key.startsWith(place)));
    return new Set([...found.flat(), ...own]);
  }

  async function readRepo(repo: string, group: Group): Promise<RepoBacklog> {
    try {
      const [owner, name] = repo.split("/");
      const [answer, setup, tries] = await Promise.all([
        api.query(ISSUES, { owner, name }, issuesSchema),
        readRun(api, repo).then(
          async ({ config, forge }) => ({ config, takes: await takesChoice(forge) }),
          (error) => ({ error: explain(error) }),
        ),
        experience.tries(group.repos),
      ]);
      const issues = answer.data?.repository?.issues.nodes;
      if (!issues)
        throw new ExplainedError("GitHub has no such repo, or your login cannot see it.");
      const open = await openBlockers(
        api,
        repo,
        issues.map(({ body }) => body),
      );
      const config = "config" in setup ? setup.config : undefined;
      const canChoose = "config" in setup && setup.takes;
      // Only one story can be the next trial, so only the first one that fits gets the offer.
      let trials = config && canChoose ? await trialsNow(repo, config, group) : undefined;
      const ready = config && canChoose ? await readyAgents(api, repo, config) : [];
      return {
        repo,
        ...("config" in setup
          ? { limit: limitOf(setup.config), setup: repoSetup(setup.config, setup.takes) }
          : setup),
        issues: issues.flatMap((issue, i) => {
          const labels = issue.labels.nodes.map((label) => label.name);
          const stopped = labels.includes(BLOCKED_LABEL);
          // The page shows these as stories.
          if (labels.includes(READY_LABEL) && !stopped) return [];
          const { number, title, url, body } = issue;
          const digest = digestOf(title, body);
          const waitsFor = open[i] ?? [];
          const judged = judge(title, body);
          const suggestions =
            config && !judged.problem
              ? suggest(
                  workItemOf(title, body),
                  kindOf({ title, labels }),
                  config,
                  tries,
                  stopped || waitsFor.length > 0 ? undefined : trials,
                  ready,
                )
              : undefined;
          if (Object.values(suggestions?.byKind ?? {}).some(({ trial }) => trial)) {
            trials = undefined;
          }
          return [
            {
              ...{ number, title, url, text: body, digest, stopped, waitsFor, suggestions },
              ...{ runner: runnerIn(labels), ...judged },
            },
          ];
        }),
      };
    } catch (error) {
      return { repo, issues: [], error: explain(error) };
    }
  }

  async function startOne(request: StartRequest, group: Group) {
    const { repo, number, digest } = request;
    const busy = await working(group.repos);
    if (busy.has(keyOf(repo, number))) {
      throw new ExplainedError("A run already works on this issue.");
    }
    const count = busy.size + here(group.repos);
    if (count >= group.parallel) {
      throw new ExplainedError(
        `${group.name ? `The workspace ${group.name}` : "This repo"} has ${count} of ${group.parallel} runs going on. Wait until one ends${group.name ? ", or change the limit of the workspace" : ""}.`,
      );
    }
    const { config, forge } = await readRun(api, repo);
    const at = `repos/${repo}/issues/${number}`;
    const issue = await api.get(at, issueSchema);
    if (issue.state !== "open" || issue.pull_request) {
      throw new ExplainedError("This is not an open issue any more.");
    }
    if (digestOf(issue.title, issue.body ?? "") !== digest) {
      throw new ExplainedError("The issue changed after you read it. Read it again.");
    }
    const { problem } = judge(issue.title, issue.body ?? "");
    if (problem) throw new ExplainedError(problem);
    const [waitsFor = []] = await openBlockers(api, repo, [issue.body ?? ""]);
    if (waitsFor.length > 0) {
      throw new ExplainedError(
        `It waits for ${waitsFor.join(", ")}. Finish that first, or correct "Blocked by" in the issue.`,
      );
    }
    const tries = await experience.tries(group.repos);
    const isWanted = request.trial || (request.alone && (await takesChoice(forge)));
    const trials = isWanted ? await trialsNow(repo, config, group, true) : undefined;
    const runner = isWanted && request.alone ? runnerIn(namesIn(issue)) : undefined;
    const ready = request.setup || runner ? await readyAgents(api, repo, config) : [];
    const comment = commentFor(request, issue, config, { tries, trials, ready, runner });
    if (comment && !(await takesChoice(forge))) {
      throw new ExplainedError(
        "This repo uses a Forge that takes no setup from here. Update the commit in its workflow, or start with the setup of `forge.yml`.",
      );
    }
    // GitHub starts a run only when the label is new.
    for (const label of [READY_LABEL, BLOCKED_LABEL]) {
      if (issue.labels.some(({ name }) => name === label)) {
        await api.remove(`${at}/labels/${encodeURIComponent(label)}`);
      }
    }
    const { kind } = request;
    if (kind && kind !== "unknown" && kindIn(issue) === "unknown") {
      // So that this story counts for its kind later. The workflow does nothing with this label.
      await api.post(`${at}/labels`, z.unknown(), { labels: [KIND_LABELS[kind]] });
    }
    // Right before the label, because the gate takes only a new one.
    if (comment) await api.post(`${at}/comments`, z.unknown(), { body: comment });
    // Before the request, because GitHub may do it although its answer gets lost.
    started.set(keyOf(repo, number), now());
    await api.post(`${at}/labels`, z.unknown(), { labels: [READY_LABEL] });
  }

  /** One request after the other, so that two of them cannot take the same free place. */
  let last: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  }

  return {
    working,
    async backlog(group: Group): Promise<Backlog> {
      const [repos, busy] = await Promise.all([
        Promise.all(group.repos.map((repo) => readRepo(repo, group))),
        // A repo with a problem already says so in its own part.
        working(group.repos).catch(() => new Set()),
      ]);
      return { repos, parallel: group.parallel, working: busy.size + here(group.repos) };
    },
    start: (requests: StartRequest[], groupOf: (repo: string) => Group) =>
      inOrder(async () => {
        const results: StartResult[] = [];
        for (const request of requests) {
          const { repo, number } = request;
          try {
            await startOne(request, groupOf(repo));
            results.push({ repo, number });
          } catch (error) {
            results.push({ repo, number, error: explain(error) });
          }
        }
        return results;
      }),
    async stop(repo: string, number: number): Promise<void> {
      const story = (await readStories(api, repo)).find((one) => one.number === number);
      const [, run] = /\/actions\/runs\/(\d+)/.exec(story?.run?.url ?? "") ?? [];
      if (story?.state !== "running" || !run) {
        throw new ExplainedError("No run works on this story now. Reload the page.");
      }
      await api.post(`repos/${repo}/actions/runs/${run}/cancel`, z.unknown(), {});
      started.delete(keyOf(repo, number));
    },
  };
}
export type Starter = ReturnType<typeof createStarter>;

/** Says if an issue still has the text that a person read. */
export const digestOf = (title: string, body: string) =>
  createHash("sha256")
    .update(JSON.stringify([title, body]))
    .digest("hex");

const workItemOf = (title: string, body: string) =>
  parseWorkItem({ issue: 1, title, body, baseSha: "0".repeat(40) });

const namesIn = ({ labels }: z.infer<typeof issueSchema>) => labels.map(({ name }) => name);
const kindIn = (issue: z.infer<typeof issueSchema>) =>
  kindOf({ title: issue.title, labels: namesIn(issue) });

/** What tells the gate the setup of a run, or `undefined` when it is the one of the file. */
function commentFor(
  { setup, kind: said = "unknown", trial: isTrial, alone }: StartRequest,
  issue: z.infer<typeof issueSchema>,
  config: Config,
  known: {
    tries: Try[];
    trials: Parameters<typeof suggest>[4];
    ready: Runtime[];
    runner?: Runner | undefined;
  },
): string | undefined {
  const { tries, trials, ready, runner } = known;
  const file = repoSetup(config, true).file;
  const item = workItemOf(issue.title, issue.body ?? "");
  const named = kindIn(issue);
  const kind = named === "unknown" ? said : named;
  const isAutomatic = config.forgedev?.choice === "automatic";
  if (alone && !setup && runner) {
    const others = countedAgents(config);
    const agent = others.find(({ runtime }) => runtime === runner);
    if (agent) return writeStartSetup({ agent, by: "person" });
    const counted = ready.filter((one) => others.some(({ runtime }) => runtime === one));
    const chosen = chooseAgent({ ...item, kind }, config, tries, counted).setup;
    // Only what a person asked for, so the label of the default agent and an unknown one change nothing.
    if (runner === "forgedev" && !isDeepStrictEqual(chosen, file)) {
      return writeStartSetup({ ...chosen, by: "forgedev" });
    }
    return isAutomatic ? writeStartSetup({ ...file, by: "person" }) : undefined;
  }
  if (alone && !setup) {
    const usual = isAutomatic ? chooseSetup({ ...item, kind }, config, tries).setup : file;
    const found = trials && trialOf({ ...trials, story: { ...item, kind }, config, tries, usual });
    return found && writeStartSetup({ ...found.setup, by: "trial" });
  }
  if (!setup || isDeepStrictEqual(setup, file)) {
    // Without a comment, the gate would choose, and not the person.
    return isAutomatic ? writeStartSetup({ ...file, by: "person" }) : undefined;
  }
  const suggested = suggest(item, kind, config, tries, trials, ready).byKind[kind];
  if (isTrial && !isDeepStrictEqual(setup, suggested?.trial?.setup)) {
    throw new ExplainedError(
      "This story cannot be a trial any more, for example because another one started. Read it again.",
    );
  }
  const by = isTrial ? "trial" : isDeepStrictEqual(setup, suggested?.setup) ? "forgedev" : "person";
  const start = { ...setup, by } as const;
  const problem = setupProblem(start, config);
  if (problem) throw new ExplainedError(`The chosen setup is not allowed. ${problem}`);
  return writeStartSetup(start);
}

/** Says with the rules of the gate if a run can start from this text. */
export function judge(title: string, body: string): Pick<BacklogIssue, "criteria" | "problem"> {
  try {
    const { criteria } = workItemOf(title, body);
    return { criteria };
  } catch (error) {
    if (!(error instanceof WorkItemError)) throw error;
    return { criteria: [], problem: error.message };
  }
}

/** Only messages that are written for people. Others are a mistake of Forge and go to the log. */
function explain(error: unknown): string {
  if (error instanceof ExplainedError || error instanceof ConfigError) return error.message;
  throw error;
}

/** The `forge.yml` and the Forge that a run would use. Rejects when a run could not start. */
export async function readRun(
  api: Api,
  repo: string,
): Promise<{ config: Config; forge: ForgeSource }> {
  const base = await readBase(api, repo);
  const [forge, source] = await Promise.all([
    forgeSource(api, repo, base.branch),
    readText(api, repo, base.sha, INIT_PATHS.config),
  ]);
  if (!forge) {
    throw new ExplainedError("Forge is not set up in this repo yet. Open its Health page first.");
  }
  const config = parseConfig(source);
  const branch = config.base_branch;
  if (!branch || branch === base.branch) return { config, forge };
  const other = await readText(api, repo, encodeURIComponent(branch), INIT_PATHS.config);
  if (other === undefined) {
    throw new ExplainedError(
      `The branch \`${branch}\` does not exist or has no \`forge.yml\`. Bring the file from \`${base.branch}\` to it.`,
    );
  }
  return { config: parseConfig(other), forge };
}
