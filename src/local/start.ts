import type { Config } from "../core/config.js";
import type { Grant } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { workBranch } from "../core/open-pulls.js";
import { budgetOf } from "../core/rounds.js";
import { type AdmissionGitHub, type Admitted, admitLocal } from "./admission.js";
import type { Entry, Journal, Lease } from "./journal.js";

/** For all rounds and reviews of a run together, as in CI. */
export const limitOf = ({ agent, review }: Pick<Config, "agent" | "review">) =>
  "max_usd" in agent ? budgetOf(agent.max_usd, review !== false) : 0;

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
