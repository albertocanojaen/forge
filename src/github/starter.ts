import { createHash } from "node:crypto";
import { z } from "zod";
import { type Config, ConfigError, parseConfig } from "../core/config.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { READY_LABEL } from "../core/gate.js";
import { INIT_PATHS } from "../core/init.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "../core/work-item.js";
import type { Api } from "./api.js";
import { openBlockers } from "./blockers.js";
import { hasWorkflow } from "./checks.js";
import { readBase, readText } from "./repo-files.js";
import { readStories } from "./stories.js";

/** The most that one run may use, together with its AI review when that is on. */
export type RunLimit =
  { usd: number } | { credits: number } | { steps: number } | { tokens: number };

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
};
export type RepoBacklog = {
  repo: string;
  issues: BacklogIssue[];
  limit?: RunLimit | undefined;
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
export type StartRequest = { repo: string; number: number; digest: string };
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
export function createStarter({ api, now = Date.now }: { api: Api; now?: () => number }) {
  const started = new Map<string, number>();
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

  async function readRepo(repo: string): Promise<RepoBacklog> {
    try {
      const [owner, name] = repo.split("/");
      const [answer, setup] = await Promise.all([
        api.query(ISSUES, { owner, name }, issuesSchema),
        readLimit(api, repo).then(
          (limit) => ({ limit }),
          (error) => ({ error: explain(error) }),
        ),
      ]);
      const issues = answer.data?.repository?.issues.nodes;
      if (!issues)
        throw new ExplainedError("GitHub has no such repo, or your login cannot see it.");
      const open = await openBlockers(
        api,
        repo,
        issues.map(({ body }) => body),
      );
      return {
        repo,
        ...setup,
        issues: issues.flatMap((issue, i) => {
          const labels = issue.labels.nodes.map((label) => label.name);
          const stopped = labels.includes(BLOCKED_LABEL);
          // The page shows these as stories.
          if (labels.includes(READY_LABEL) && !stopped) return [];
          const { number, title, url, body } = issue;
          const digest = digestOf(title, body);
          const waitsFor = open[i] ?? [];
          return [
            { number, title, url, text: body, digest, stopped, waitsFor, ...judge(title, body) },
          ];
        }),
      };
    } catch (error) {
      return { repo, issues: [], error: explain(error) };
    }
  }

  async function startOne({ repo, number, digest }: StartRequest, group: Group) {
    const busy = await working(group.repos);
    if (busy.has(keyOf(repo, number))) {
      throw new ExplainedError("A run already works on this issue.");
    }
    if (busy.size >= group.parallel) {
      throw new ExplainedError(
        `${group.name ? `The workspace ${group.name}` : "This repo"} has ${busy.size} of ${group.parallel} runs going on. Wait until one ends${group.name ? ", or change the limit of the workspace" : ""}.`,
      );
    }
    await readLimit(api, repo);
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
    // GitHub starts a run only when the label is new.
    for (const label of [READY_LABEL, BLOCKED_LABEL]) {
      if (issue.labels.some(({ name }) => name === label)) {
        await api.remove(`${at}/labels/${encodeURIComponent(label)}`);
      }
    }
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
    async backlog(group: Group): Promise<Backlog> {
      const [repos, busy] = await Promise.all([
        Promise.all(group.repos.map(readRepo)),
        // A repo with a problem already says so in its own part.
        working(group.repos).catch(() => new Set()),
      ]);
      return { repos, parallel: group.parallel, working: busy.size };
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

/** Says with the rules of the gate if a run can start from this text. */
export function judge(title: string, body: string): Pick<BacklogIssue, "criteria" | "problem"> {
  try {
    const { criteria } = parseWorkItem({ issue: 1, title, body, baseSha: "0".repeat(40) });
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

/** The limit in the `forge.yml` that a run would use. Rejects when a run could not start. */
export async function readLimit(api: Api, repo: string): Promise<RunLimit> {
  const base = await readBase(api, repo);
  const [ready, source] = await Promise.all([
    hasWorkflow(api, repo, base.branch),
    readText(api, repo, base.sha, INIT_PATHS.config),
  ]);
  if (!ready) {
    throw new ExplainedError("Forge is not set up in this repo yet. Open its Health page first.");
  }
  let config: Config = parseConfig(source);
  const branch = config.base_branch;
  if (branch && branch !== base.branch) {
    const other = await readText(api, repo, encodeURIComponent(branch), INIT_PATHS.config);
    if (other === undefined) {
      throw new ExplainedError(
        `The branch \`${branch}\` does not exist or has no \`forge.yml\`. Bring the file from \`${base.branch}\` to it.`,
      );
    }
    config = parseConfig(other);
  }
  const { agent, review } = config;
  // The review has two tries with half of the limits each.
  const tries = review ? 2 : 0;
  const half = (value: number, least = 1) => Math.max(least, Math.floor(value / 2));
  switch (agent.runtime) {
    case "claude-code":
      return { usd: agent.max_usd + (tries * agent.max_usd) / 2 };
    case "copilot":
      return { credits: agent.max_credits + tries * half(agent.max_credits, 30) };
    case "opencode":
      return { steps: agent.max_steps + tries * half(agent.max_steps) };
    case "codex":
      return { tokens: agent.max_tokens + tries * half(agent.max_tokens) };
  }
}
