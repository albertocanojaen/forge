import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { stateOf } from "../core/execution.js";
import type { Grant } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { readLocalNote, writeLocalNote } from "../core/local-note.js";
import { openPullsProblem, withoutDraft, workBranch } from "../core/open-pulls.js";
import { type Api, createApi, NoAccessError, NoDraftsError } from "../github/api.js";
import { createGit } from "../github/git.js";
import { plainTitle, pullBody, pushPatch } from "../github/push-patch.js";
import { readRuns } from "../github/stories.js";
import {
  isFor,
  readVerifications,
  VERIFY_FILE,
  type Verification,
} from "../github/verifications.js";
import { ghToken } from "../server/login.js";
import { type AdmissionGitHub, recheck } from "./admission.js";
import { loadCandidate } from "./candidate.js";
import type { Lease } from "./journal.js";
import { type LocalProof, localProof, toolsOf } from "./proof.js";
import type { Workspace } from "./workspace.js";

export type PullRequest = {
  number: number;
  open: boolean;
  /** The commit of its branch. */
  head: string;
  base: string;
  body: string;
};
/** What can write to GitHub. No worker and no command of a project ever gets it. */
export type PublishApi = {
  /** Of the work branch in this repo, also the closed ones, the newest first. */
  pullRequests(branch: string): Promise<PullRequest[]>;
  /** Throws `NoDraftsError` when the repo has none. */
  createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
    draft: boolean;
  }): Promise<number>;
  comments(pull: number): Promise<string[]>;
  comment(pull: number, body: string): Promise<void>;
  /** If the repo has the workflow that only verifies, so CI tests what comes from a computer. */
  canVerify(): Promise<boolean>;
  /** Starts that workflow for exactly this commit. */
  startVerification(pull: number, commit: string): Promise<void>;
  /** The runs of that workflow for this commit, the newest first. */
  verifications(pull: number, commit: string): Promise<Verification[]>;
  /** If a run of Forge in CI works on a story with this title now. */
  isRunning(title: string): Promise<boolean>;
};
export type Publisher = {
  api: PublishApi;
  /** Where Git pushes to, and the login for it. */
  url: string;
  token: string;
};

const pullsSchema = z.array(
  z.object({
    number: z.int().positive(),
    state: z.string(),
    body: z.string().nullable(),
    head: z.object({
      ref: z.string(),
      sha: z.string(),
      repo: z.object({ full_name: z.string() }).nullable(),
    }),
    base: z.object({ ref: z.string() }),
  }),
);
const numberSchema = z.object({ number: z.int().positive() });

export function createPublishApi(api: Api, repo: string): PublishApi {
  const at = `repos/${repo}`;
  return {
    async pullRequests(branch) {
      const head = encodeURIComponent(`${repo.split("/")[0]}:${branch}`);
      const found = await api.get(`${at}/pulls?state=all&per_page=100&head=${head}`, pullsSchema);
      return found
        .filter(
          (one) =>
            one.head.ref === branch &&
            one.head.repo?.full_name.toLowerCase() === repo.toLowerCase(),
        )
        .map((one) => ({
          ...{ number: one.number, open: one.state === "open", head: one.head.sha },
          ...{ base: one.base.ref, body: one.body ?? "" },
        }));
    },
    createPullRequest: async (input) => (await api.post(`${at}/pulls`, numberSchema, input)).number,
    comments: async (pull) =>
      (
        await api.get(
          `${at}/issues/${pull}/comments?per_page=100`,
          z.array(z.object({ body: z.string().nullish() })),
        )
      ).map(({ body }) => body ?? ""),
    comment: async (pull, body) => {
      await api.post(`${at}/issues/${pull}/comments`, z.unknown(), { body });
    },
    canVerify: async () => {
      const path = `${at}/actions/workflows/${VERIFY_FILE}`;
      try {
        return (await api.get(path, z.object({ state: z.string() }))).state === "active";
      } catch (error) {
        if (error instanceof NoAccessError && error.status === 404) return false;
        throw error;
      }
    },
    startVerification: async (pull, commit) => {
      const { default_branch: ref } = await api.get(
        at,
        z.object({ default_branch: z.string().min(1) }),
      );
      const inputs = { pull: String(pull), commit };
      const path = `${at}/actions/workflows/${VERIFY_FILE}/dispatches`;
      await api.post(path, z.unknown(), { ref, inputs });
    },
    verifications: async (pull, commit) =>
      (await readVerifications(api, repo)).filter((one) => isFor(one, pull, commit)),
    isRunning: async (title) =>
      (await readRuns(api, repo)).some(
        (run) => run.status !== "completed" && run.display_title === title,
      ),
  };
}

/** With the login of the person, which only this process has. */
export const publisherOf = async (repo: string): Promise<Publisher> => ({
  api: createPublishApi(createApi({ token: ghToken }), repo),
  url: `https://github.com/${repo}.git`,
  token: await ghToken(),
});

export type PublishInput = Publisher & {
  lease: Lease;
  workspace: Workspace;
  /** SHA-256 of the patch that the person said yes to. */
  approved: string;
  github: AdmissionGitHub;
  grants: Grant[];
  ask?: ((question: string) => Promise<boolean>) | undefined;
};

const stop = (why: string) => new ExplainedError(`${why} Nothing was published.`);

/**
 * Opens a draft pull request with a patch that a person read. Everything is checked again first, and
 * nothing of the project runs here. After a lost answer it looks at what GitHub has, and writes only
 * what is missing. Gives the number of the pull request.
 */
export async function publishRun(input: PublishInput): Promise<number> {
  const { lease, workspace, approved, github, grants, api, url, token, ask } = input;
  const { execution, request } = lease.entry();
  const { repository, issue, baseSha, run } = execution;
  const { baseBranch, textDigest, head } = request;

  const { candidate, patchFile } = loadCandidate(workspace, execution);
  if (candidate.patch.sha256 !== approved) throw stop("The patch is not the one that you read.");
  const proof = localProof(workspace, execution);
  if (!proof.evidence) throw stop("There is no proof for this patch any more. Test it again.");
  const admission = await recheck(
    { repo: repository, baseBranch, textDigest, workItem: { issue, baseSha } },
    { github, grants },
  );
  if (!admission.allowed) throw stop(admission.reason);
  const { workItem } = admission.story;
  if (await api.isRunning(workItem.title)) {
    throw stop(
      "A run of Forge in CI works on this story now. Wait for it, and look at its result.",
    );
  }

  const branch = workBranch(issue);
  const pulls = await api.pullRequests(branch);
  const open = pulls.filter((one) => one.open);
  const problem = openPullsProblem(open, branch, baseBranch);
  if (problem) throw new ExplainedError(problem);

  const folder = mkdtempSync(join(workspace.root, "publish-"));
  let commit: string;
  try {
    const git = createGit(folder, url, token);
    git.init(baseSha);
    const baseTip = git.remoteTip(baseBranch);
    if (!baseTip) throw stop(`The branch \`${baseBranch}\` is gone.`);
    const tip = git.remoteTip(branch) ?? null;
    const sent = lease.entry().publication?.commit;
    if (sent && tip === sent) {
      // The push went well, and only its answer got lost.
      commit = sent;
    } else if (tip !== head) {
      throw stop(
        `The branch \`${branch}\` has commits that this run does not know, from a person or another run. They are as they were. Look at them first. To go on without them, rename the branch.`,
      );
    } else {
      const closed = pulls.find((one) => !one.open && one.head === sent);
      if (closed) {
        throw stop(`Pull request #${closed.number} with this work is closed or merged.`);
      }
      if (stateOf(execution) === "verified") lease.enter("publishing");
      commit = pushPatch({
        ...{ git, workItem, branch, patchFile, localRun: run, expected: head },
        base: { name: baseBranch, tip: baseTip },
        onCommit: (commit) => lease.publish({ commit }),
      });
      // The branch had this work already.
      lease.publish({ commit });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  const about = aboutLocal(lease, commit, proof);
  let number = open[0]?.number;
  if (number === undefined) {
    const closed = pulls.find((one) => one.head === commit);
    if (closed) {
      const reason = `Pull request #${closed.number} with this work is closed or merged, so Forge opened no other one. Open it again on GitHub if you want it.`;
      lease.note(reason);
      throw new ExplainedError(reason);
    }
    const body = `${pullBody(issue, baseBranch, await github.defaultBranch())}\n\n${about}`;
    const pull = { title: plainTitle(workItem.title), head: branch, base: baseBranch };
    try {
      number = await api.createPullRequest({ ...pull, body, draft: true });
    } catch (error) {
      if (!(error instanceof NoDraftsError)) throw error;
      const question = `${repository} has no draft pull requests, so nothing would hold back a merge. Open a normal one?`;
      if (!(await ask?.(question))) {
        const reason = `The work is on the branch \`${branch}\`, and there is no pull request, because you said no to a normal one. Run \`forge local publish ${run}\` to be asked again.`;
        lease.note(reason);
        throw new ExplainedError(reason);
      }
      number = await api.createPullRequest({ ...pull, body: withoutDraft(body), draft: false });
    }
  } else {
    // Its text is of an earlier run, or of a person.
    const texts = [open[0]?.body ?? "", ...(await api.comments(number))];
    if (!texts.some((text) => readLocalNote(text)?.commit === commit)) {
      await api.comment(number, about);
    }
  }
  lease.publish({ commit, pull: number });
  lease.enter("published");
  return number;
}

/**
 * Lets CI test what this run published, when the repo has the workflow for it. A request whose answer
 * got lost started a run, so it looks for that one first. Gives `undefined` when the repo has none.
 */
export async function verifyInCi(
  lease: Lease,
  api: PublishApi,
  wait: (ms: number) => Promise<unknown>,
): Promise<Verification | undefined> {
  const { publication } = lease.entry();
  if (!publication?.pull || !(await api.canVerify())) return undefined;
  const { pull, commit } = publication;
  const now = (await api.pullRequests(workBranch(lease.get().issue))).find(
    (one) => one.number === pull,
  );
  if (!now?.open || now.head !== commit) {
    throw new ExplainedError(
      `#${pull} is closed or has newer commits, so CI does not test the ones of this run.`,
    );
  }
  // One that ended badly is worth another try. The others say all that a new one would.
  const isUseful = ({ state }: Verification) => state === "running" || state === "passed";
  let [found] = await api.verifications(pull, commit);
  if (!found || !isUseful(found)) {
    const old = found?.run;
    await api.startVerification(pull, commit);
    found = undefined;
    // GitHub needs a moment before it lists the run.
    for (let tries = 0; tries < 10 && !found; tries++) {
      if (tries > 0) await wait(2_000);
      found = (await api.verifications(pull, commit)).find(({ run }) => run !== old);
    }
    if (!found) {
      throw new ExplainedError(
        "Forge asked CI to test this commit, and GitHub does not show the run yet. Look at the page Actions of the repo.",
      );
    }
  }
  lease.publish({ ...publication, verification: { run: found.run, url: found.url } });
  return found;
}

/** Says on GitHub where the evidence comes from. It has no text of a test or of the agent. */
function aboutLocal(lease: Lease, commit: string, proof: LocalProof): string {
  const { run } = lease.get();
  const { evidence, criteria, failed, review } = proof;
  if (!evidence) throw stop("There is no proof for this patch any more.");
  const count = (status: string) => criteria.filter((one) => one.status === status).length;
  const { patch, fingerprint } = evidence;
  return [
    "**Local evidence, not from CI.** The agent and the tests of this commit ran on the computer of the person who published it. That is no proof for others. Wait for the checks of this repo, or run the tests yourself.",
    [
      `- Commit: ${commit}`,
      `- Local run: ${run}`,
      `- Criteria there: ${count("proven")} proven, ${count("failed")} failed, ${count("no_proof")} without proof`,
      ...(review
        ? [
            "verdicts" in review.result
              ? `- Review there: a second agent accepted ${review.result.verdicts.filter(({ verdict }) => verdict === "accepted").length} of ${criteria.length} criteria`
              : "- Review there: none, although `forge.yml` asks for one",
          ]
        : []),
      ...(failed ? [`- Not a success there: the stage "${failed.stage}"`] : []),
      `- Patch (SHA-256): \`${patch}\``,
      `- Environment (SHA-256): \`${fingerprint}\``,
    ].join("\n"),
    writeLocalNote({
      ...{ version: 1, run, commit, patch, fingerprint },
      criteria: criteria.map(({ id, status }) => ({ id, status })),
      ...(evidence && { tools: toolsOf(evidence) }),
    }),
  ].join("\n\n");
}
