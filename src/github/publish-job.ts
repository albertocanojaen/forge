import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import { ExplainedError, FAILURE_FILE } from "../core/failure.js";
import { openPullsProblem, workBranch } from "../core/open-pulls.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import { createGitHubClient, type PublishGitHub, tokenSchema } from "./client.js";
import { createGit } from "./git.js";
import { plainTitle, pullBody, pushPatch } from "./push-patch.js";

const envSchema = z.object({
  /** Where the run works from, as `gate` found it. The PR goes to this branch. */
  FORGE_BASE_BRANCH: z.string().min(1),
  FORGE_BASE_SHA: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  /** For an `issues` event this is the default branch. */
  GITHUB_REF_NAME: z.string().min(1),
  /** Where a step leaves its outputs. */
  GITHUB_OUTPUT: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});
const eventSchema = z.object({
  issue: z.object({
    number: z.int().positive(),
    /** When the label came, by the clock of GitHub. */
    updated_at: z.iso.datetime().optional(),
  }),
});

export type PublishOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where `work-item.json`, `run.json` and `changes.patch` are. */
  folder: string;
  log: (line: string) => void;
  github?: PublishGitHub;
};

/** The `publish` job: pushes the patch to `forge/issue-N` and opens a draft PR. */
export async function publishJob(options: PublishOptions): Promise<number> {
  const { environment, folder, log } = options;
  const failureFile = join(folder, FAILURE_FILE);
  // The files of the agent are in this folder too, and only Forge may write this one.
  rmSync(failureFile, { force: true });
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const env = parsed.data;

  let workItem: WorkItem;
  let startedAt: string | undefined;
  try {
    const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
    const event = eventSchema.parse(read(env.GITHUB_EVENT_PATH));
    startedAt = event.issue.updated_at;
    workItem = workItemSchema.parse(read(join(folder, "work-item.json")));
    const { status } = agentRunSchema.parse(read(join(folder, "run.json")));
    // The event and the commit do not come from files, so those cannot choose another issue or config.
    if (workItem.issue !== event.issue.number || workItem.baseSha !== env.FORGE_BASE_SHA) {
      throw new Error("work-item.json is from another run");
    }
    if (status !== "ok") throw new Error("the agent run did not end well");
  } catch {
    log(
      "Error: work-item.json, run.json or the event is missing, not valid or not from a good run. Run `forge gate` and `forge implement` first.",
    );
    return 1;
  }

  const { issue, title } = workItem;
  const branch = workBranch(issue);
  const github =
    options.github ??
    createGitHubClient({
      apiUrl: env.GITHUB_API_URL,
      repo: env.GITHUB_REPOSITORY,
      token: env.GITHUB_TOKEN,
    });
  const gitDir = mkdtempSync(join(tmpdir(), "forge-publish-"));
  try {
    const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}.git`;
    const git = createGit(gitDir, url, env.GITHUB_TOKEN);
    const patchFile = join(folder, "changes.patch");
    const base = env.FORGE_BASE_BRANCH;
    git.init(workItem.baseSha);
    // First, because GitHub closes or moves the PRs to a branch that is deleted.
    const baseTip = git.remoteTip(base);
    if (!baseTip) {
      throw new ExplainedError(
        `The branch \`${base}\` was deleted during the run, so there is nowhere to send the pull request. Nothing was pushed. Restore the branch, or correct \`base_branch\` in \`forge.yml\`, and run again.`,
      );
    }
    const pulls = await github.openPullRequests(branch);
    const problem = openPullsProblem(pulls, branch, base);
    if (problem) throw new ExplainedError(problem);
    const [open] = pulls;
    const commit = pushPatch({
      ...{ git, workItem, branch, patchFile, base: { name: base, tip: baseTip } },
      startedAt,
    });
    const number =
      open?.number ??
      (await github.createDraftPullRequest({
        title: plainTitle(title),
        head: branch,
        base,
        body: pullBody(issue, base, env.GITHUB_REF_NAME),
      }));
    // `verify` tests this commit, also when somebody pushes to the branch in the meantime, and
    // `report` comments on this pull request.
    appendFileSync(env.GITHUB_OUTPUT, `commit=${commit}\npull=${number}\n`);
    log(`${open ? "Updated" : "Opened draft"} PR #${number} from ${branch}.`);
    return 0;
  } catch (error) {
    log(`Error: ${messageOf(error)}`);
    // Other errors can hold paths and output of programs, so they stay in the log.
    if (error instanceof ExplainedError) {
      writeFileSync(failureFile, JSON.stringify({ reason: error.message }));
    }
    return 1;
  } finally {
    rmSync(gitDir, { recursive: true, force: true });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
