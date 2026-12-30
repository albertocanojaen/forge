import type { Config } from "../core/config.js";
import type { Grant } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { workBranch } from "../core/open-pulls.js";
import { budgetOf } from "../core/rounds.js";
import type { Api } from "../github/api.js";
import { readStories } from "../github/stories.js";
import { type AdmissionGitHub, type Admitted, admitLocal } from "./admission.js";
import type { Entry, Journal, Lease } from "./journal.js";
import { requireEnvironment } from "./readiness.js";
import { keepCommit } from "./source.js";

/** For all rounds and reviews of a run together, as in CI. */
export const limitOf = ({ agent, review }: Pick<Config, "agent" | "review">) =>
  "max_usd" in agent ? budgetOf(agent.max_usd, review !== false) : 0;

/** A story that passed all checks, with the folder of this computer that has its commit. */
export type Prepared = { github: AdmissionGitHub; story: Admitted; clone: string };

/** All checks before a start, and the commit that it needs. It starts nothing. */
export async function prepareStory(input: {
  api: Api;
  github: AdmissionGitHub;
  data: string;
  repo: string;
  issue: number;
  grants: Grant[];
  token: string;
  url?: string | undefined;
}): Promise<Prepared> {
  const { api, github, data, repo, issue, grants, token, url } = input;
  const admission = await admitLocal({ github, repo, issue, grants });
  if (!admission.allowed) throw new ExplainedError(admission.reason);
  const { story } = admission;
  const inCi = (await readStories(api, repo)).find(({ number }) => number === issue);
  if (inCi?.state === "running" || inCi?.state === "waiting") {
    throw new ExplainedError(`A run in CI works on #${issue} now. Wait for it, or stop it there.`);
  }
  const { baseSha: sha } = story.workItem;
  const clone = await keepCommit({ data, repo, sha, url, token });
  requireEnvironment(data, clone, sha);
  return { github, story, clone };
}

/** Reserves a story that a person approved. It starts nothing. */
export async function claimStory(input: {
  github: AdmissionGitHub;
  journal: Journal;
  story: Admitted;
  /** A folder of this computer that has the base commit. */
  clone: string;
  by: Entry["request"]["by"];
}): Promise<Lease> {
  const { github, journal, story, clone, by } = input;
  const { repo, workItem, baseBranch, textDigest, config } = story;
  // The commit that a person decides about. Another one at the end means that somebody worked there.
  const head = (await github.branchTip(workBranch(workItem.issue))) ?? null;
  const claimed = journal.claim({
    ...{ repository: repo, runtime: config.agent.runtime, workItem },
    request: { clone, baseBranch, textDigest, head, by },
    // The policy lets only an agent with a limit through.
    limit: limitOf(config),
  });
  if (claimed.acquired) return claimed.lease;
  throw new ExplainedError(
    `Run ${claimed.run} has this story already, so no other one started. See it with \`forge local show ${claimed.run}\`.`,
  );
}

/** The story of a run, only while it is still the one that a person approved. */
export async function sameStory(input: {
  github: AdmissionGitHub;
  grants: Grant[];
  entry: Entry;
}): Promise<Admitted> {
  const { github, grants, entry } = input;
  const { run, repository, issue, baseSha } = entry.execution;
  const admission = await admitLocal({ github, repo: repository, issue, grants });
  if (!admission.allowed) throw new ExplainedError(admission.reason);
  const { story } = admission;
  if (story.textDigest === entry.request.textDigest && story.workItem.baseSha === baseSha) {
    return story;
  }
  throw new ExplainedError(
    `The issue or its branch changed after this run started. End it with \`forge local cancel ${run}\`, and start the story again.`,
  );
}
