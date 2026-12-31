import { z } from "zod";
import { ConfigError, parseConfig } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import { VERIFY_WORKFLOW } from "../core/init.js";
import { readLocalNote } from "../core/local-note.js";
import { type Branches, BUTTONS, type Route, routeOf } from "../core/merges.js";
import { openOf, proofFor } from "../core/stories.js";
import { readProof } from "../report/read-comments.js";
import type { Api } from "./api.js";
import { COMMENTS, movedIn, ofForge } from "./stories.js";
import { isFor, readVerifications, type VerificationState } from "./verifications.js";

export type MergeChecks = "passed" | "failed" | "running" | "none";
export type OpenPull = {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  base: string;
  head: string;
  /** The commit that a person sees. Nothing else is merged. */
  sha: string;
  checks: MergeChecks;
  conflicts: boolean;
  route: Route;
  /**
   * Of the newest run in CI for exactly this commit. Only for work from the computer of a person, in
   * a repo with the workflow that verifies it.
   */
  verification?: VerificationState | "missing";
  /** The criteria of its proof that failed or have no test. */
  open?: ReturnType<typeof openOf>;
  /** That proof is for an earlier commit. */
  oldProof?: boolean | undefined;
};
export type Merges = {
  branches: Branches;
  pulls: OpenPull[];
  /** How many commits production does not have yet, when no release is open. */
  waiting: number;
};

const NEWEST = 50;
const QUERY = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    main: ref(qualifiedName: "refs/heads/main") { name }
    config: object(expression: "HEAD:forge.yml") { ... on Blob { text } }
    verify: object(expression: "HEAD:${VERIFY_WORKFLOW}") { __typename }
    pullRequests(states: OPEN, first: ${NEWEST}, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        id number title url isDraft baseRefName headRefName headRefOid isCrossRepository mergeable body
        comments(last: 100) { ${COMMENTS} }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;
const pullSchema = z.object({
  id: z.string(),
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  isDraft: z.boolean(),
  baseRefName: z.string(),
  headRefName: z.string(),
  headRefOid: z.string(),
  isCrossRepository: z.boolean(),
  mergeable: z.string(),
  body: z.string().default(""),
  comments: z
    .object({
      nodes: z.array(
        z.object({
          body: z.string(),
          authorAssociation: z.string().optional(),
          author: z.object({ login: z.string(), __typename: z.string() }).nullable().default(null),
        }),
      ),
    })
    .default({ nodes: [] }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }),
      }),
    ),
  }),
});
const name = z.object({ name: z.string() }).nullable();
const answerSchema = z.object({
  data: z.object({
    repository: z
      .object({
        defaultBranchRef: name,
        main: name,
        verify: z.unknown(),
        config: z.object({ text: z.string().nullish() }).nullable(),
        pullRequests: z.object({ nodes: z.array(pullSchema) }),
      })
      .nullable(),
  }),
});

/** Where the work comes together, and what production has. */
export function branchesOf(
  standard: string,
  config: string | undefined,
  hasMain: boolean,
): Branches {
  let work: string | undefined;
  try {
    work = parseConfig(config).base_branch;
  } catch (error) {
    // The tab Agent of the page says what is wrong with it.
    if (!(error instanceof ConfigError)) throw error;
  }
  if (work && work !== standard) return { work, release: standard };
  return { work: standard, ...(hasMain && standard !== "main" && { release: "main" }) };
}

const CHECKS: Record<string, MergeChecks> = {
  SUCCESS: "passed",
  PENDING: "running",
  EXPECTED: "running",
};

async function read(api: Api, repo: string) {
  const [owner, name] = repo.split("/");
  const { repository } = (await api.query(QUERY, { owner, name }, answerSchema)).data;
  if (!repository) {
    throw new ExplainedError(`GitHub shows no repo ${repo} for your login. Check your access.`);
  }
  const standard = repository.defaultBranchRef?.name ?? "main";
  const config = repository.config?.text ?? undefined;
  const branches = branchesOf(standard, config, repository.main !== null);
  /** Work from a computer. What the text says is no proof, and only makes Forge stricter. */
  const isLocal = ({ body, comments }: z.infer<typeof pullSchema>) =>
    [body, ...comments.nodes.map((one) => one.body)].some((text) => readLocalNote(text));
  const { nodes } = repository.pullRequests;
  const runs =
    repository.verify && nodes.some(isLocal) ? await readVerifications(api, repo) : undefined;
  const pulls = nodes.map((one): OpenPull & { id: string } => {
    const state = one.commits.nodes[0]?.commit.statusCheckRollup?.state;
    const { baseRefName: base, headRefName: head } = one;
    const [found] = ofForge(one.comments).flatMap((body) => readProof(body) ?? []);
    const proof = found && proofFor(found, one.headRefOid);
    const open = proof && openOf(proof, movedIn(one.comments));
    return {
      ...{ id: one.id, number: one.number, title: one.title, url: one.url, base, head },
      draft: one.isDraft,
      sha: one.headRefOid,
      checks: state === undefined ? "none" : (CHECKS[state] ?? "failed"),
      conflicts: one.mergeable === "CONFLICTING",
      ...(runs &&
        isLocal(one) && {
          verification:
            runs.find((run) => isFor(run, one.number, one.headRefOid))?.state ?? "missing",
        }),
      ...(open?.length && { open, oldProof: proof?.old }),
      route: routeOf({ base, head, fromFork: one.isCrossRepository }, branches),
    };
  });
  return { branches, pulls };
}

const branchPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");

/** The open pull requests of a repo, and how each one must be merged. */
export async function readMerges(api: Api, repo: string): Promise<Merges> {
  const { branches, pulls } = await read(api, repo);
  const { work, release } = branches;
  let waiting = 0;
  if (release && !pulls.some(({ base, head }) => base === release && head === work)) {
    const range = `${branchPath(release)}...${branchPath(work)}`;
    const schema = z.object({ ahead_by: z.int(), files: z.array(z.unknown()).default([]) });
    const { ahead_by, files } = await api.get(`repos/${repo}/compare/${range}`, schema);
    // After a sync there are commits without a change.
    waiting = files.length > 0 ? ahead_by : 0;
  }
  return { branches, pulls: pulls.map(({ id: _, ...pull }) => pull), waiting };
}

const NOT_VERIFIED: Record<Exclude<NonNullable<OpenPull["verification"]>, "passed">, string> = {
  running: "CI still tests this commit, which comes from a computer.",
  failed: "CI did not confirm this commit, which comes from a computer. Read the comment of Forge.",
  missing:
    "CI did not test this commit, which comes from a computer. Start the workflow Forge verify for it.",
};

/** Why a person cannot merge it here, if so. Without checks they can, when they say yes to that. */
export function blockerOf({
  route,
  checks,
  conflicts,
  verification,
}: OpenPull): string | undefined {
  if ("problem" in route) return route.problem;
  if (conflicts) return "It has conflicts. Solve them on its branch.";
  if (checks === "failed") return "A check failed. Correct it first.";
  if (checks === "running") return "The checks still run.";
  if (verification && verification !== "passed") return NOT_VERIFIED[verification];
  return undefined;
}

const mergedSchema = z.object({ merged: z.boolean() });
const READY = `mutation ($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`;
const readySchema = z.object({ errors: z.array(z.unknown()).max(0).optional() });

/** Merges what the person saw, with the one right method. Only a person starts this. */
export async function mergePull(
  api: Api,
  repo: string,
  seen: {
    number: number;
    sha: string;
    unchecked?: boolean | undefined;
    /** The criteria without proof that the person said yes to. */
    open?: string[] | undefined;
  },
): Promise<string> {
  const pull = (await read(api, repo)).pulls.find(({ number }) => number === seen.number);
  if (!pull) throw new ExplainedError(`#${seen.number} is not open any more. Reload the page.`);
  if (pull.sha !== seen.sha) {
    throw new ExplainedError(`#${pull.number} has new commits. Read them, and merge it then.`);
  }
  const blocker = blockerOf(pull);
  const { route } = pull;
  if (blocker || "problem" in route) throw new ExplainedError(blocker ?? "It cannot be merged.");
  if (pull.checks === "none" && !seen.unchecked) {
    throw new ExplainedError(
      `No check has run for #${pull.number}. Start them on GitHub, or choose to merge without checks.`,
    );
  }
  const unseen = (pull.open ?? []).filter(({ id }) => !seen.open?.includes(id));
  if (unseen.length > 0) {
    const ids = unseen.map(({ id }) => id).join(", ");
    throw new ExplainedError(
      `No test proves ${ids} of #${pull.number}. Look at the criteria, and merge it only when you say yes to that.`,
    );
  }
  if (pull.draft) await api.query(READY, { id: pull.id }, readySchema);
  await api.put(`repos/${repo}/pulls/${pull.number}/merge`, mergedSchema, {
    merge_method: route.method,
    sha: pull.sha,
  });
  // Only a branch that Forge made. The others belong to people.
  if (/^forge\/issue-\d+$/.test(pull.head)) {
    await api.remove(`repos/${repo}/git/refs/heads/${pull.head}`).catch(() => {});
  }
  return `#${pull.number} is merged into ${pull.base} ("${BUTTONS[route.method]}").`;
}

const DRAFT = `mutation ($id: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`;
const changedSchema = z.object({
  data: z
    .record(
      z.string(),
      z.object({ pullRequest: z.object({ isDraft: z.boolean() }).nullable() }).nullable(),
    )
    .nullish(),
});

/** Marks an open pull request as ready for review, or turns it back into a draft. */
export async function setDraft(
  api: Api,
  repo: string,
  { number, draft }: { number: number; draft: boolean },
): Promise<string> {
  const pull = (await read(api, repo)).pulls.find((one) => one.number === number);
  if (!pull) throw new ExplainedError(`#${number} is not open any more. Reload the page.`);
  if (pull.draft !== draft) {
    // GitHub answers with 200 and an error in the text when it refuses this.
    const { data } = await api.query(draft ? DRAFT : READY, { id: pull.id }, changedSchema);
    const [changed] = Object.values(data ?? {});
    if (changed?.pullRequest?.isDraft !== draft) {
      throw new ExplainedError(
        draft
          ? `#${number} is no draft, because GitHub refused it. A private repo on GitHub Free has no drafts, and your login must be able to write in ${repo}.`
          : `#${number} is still a draft, because GitHub refused the change. Your login must be able to write in ${repo}.`,
      );
    }
  }
  return `#${number} is ${draft ? "a draft" : "ready for review"} now.`;
}

/** Opens the pull request that brings the work to production. */
export async function openRelease(
  api: Api,
  repo: string,
): Promise<{ number: number; url: string }> {
  const { branches, waiting } = await readMerges(api, repo);
  const { work, release } = branches;
  if (!release || waiting === 0) {
    throw new ExplainedError("There is nothing new to release, or a release is open already.");
  }
  const schema = z.object({ number: z.int(), html_url: z.url() });
  const { number, html_url: url } = await api.post(`repos/${repo}/pulls`, schema, {
    title: `Release ${work} to ${release}`,
    head: work,
    base: release,
    body: `Brings ${waiting} commits to production. Look at them on staging first.\n\nMerge this with **${BUTTONS.merge}**, not with a squash.`,
  });
  return { number, url };
}
