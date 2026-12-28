import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import { CAN_WRITE, findBase, type GateGitHub } from "../core/gate.js";
import { parseWorkItem, WorkItemError } from "../core/work-item.js";
import { createGitHubClient, tokenSchema, type VerifyGitHub } from "./client.js";

const commitSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
const envSchema = z.object({
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_OUTPUT: z.string().min(1),
  GITHUB_REF: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  /** The commit of the default branch that the workflow comes from. */
  GITHUB_SHA: commitSchema,
  GITHUB_TOKEN: tokenSchema,
});
/** What GitHub sends for `workflow_dispatch`. A person chose the inputs, so they are only a question. */
const eventSchema = z.object({
  inputs: z.object({
    pull: z
      .string()
      .regex(/^[1-9]\d{0,9}$/)
      .transform(Number),
    commit: commitSchema,
  }),
  repository: z.object({ default_branch: z.string().min(1) }),
  sender: z.object({
    id: z.int().positive(),
    login: z.string().regex(/^[A-Za-z0-9_-]+(\[bot\])?$/),
  }),
});

export type AdmitGitHub = VerifyGitHub &
  Pick<GateGitHub, "permissionOf" | "readFile" | "branchTip">;
export type AdmitOptions = {
  environment: NodeJS.ProcessEnv;
  folder: string;
  log: (line: string) => void;
  github?: AdmitGitHub;
};

const refuse = (why: string) => new ExplainedError(`Nothing was tested. ${why}`);

/**
 * The `admit` job: decides if a commit may be verified. It must be the newest one of the open pull
 * request of a story in this repo. What the tests run and what they must prove comes from the base
 * branch and from the issue, never from the request or the pull request.
 */
export async function admitJob(options: AdmitOptions): Promise<number> {
  const { environment, folder, log } = options;
  const outFile = join(folder, "work-item.json");
  rmSync(outFile, { force: true });
  const env = envSchema.safeParse(environment);
  if (!env.success) {
    const names = env.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_TOKEN: token } = env.data;
  const github =
    options.github ?? createGitHubClient({ apiUrl: env.data.GITHUB_API_URL, repo, token });
  try {
    const event = eventSchema.safeParse(
      JSON.parse(readFileSync(env.data.GITHUB_EVENT_PATH, "utf8")),
    );
    if (!event.success) {
      throw refuse("Give the number of the pull request and the full id of its newest commit.");
    }
    const { inputs, repository, sender } = event.data;
    const { pull: number, commit } = inputs;
    const { default_branch: defaultBranch } = repository;
    // Another branch can have another version of the workflow.
    if (env.data.GITHUB_REF !== `refs/heads/${defaultBranch}`) {
      throw refuse(`Start this workflow from the branch "${defaultBranch}".`);
    }
    if (!CAN_WRITE.includes(await github.permissionOf(sender.login, sender.id))) {
      throw refuse("Only people with write access to this repo can start this.");
    }

    const pull = await github.pullRequest(number);
    const issue = Number(/^forge\/issue-([1-9]\d{0,9})$/.exec(pull.head.branch)?.[1]);
    if (!pull.open || !issue || pull.head.repo?.toLowerCase() !== repo.toLowerCase()) {
      throw refuse(`#${number} is not an open pull request of a story of Forge in this repo.`);
    }
    if (pull.head.sha !== commit) {
      throw refuse(`#${number} has another newest commit now. Start this again for that one.`);
    }
    const { baseSha, baseBranch } = await findBase({ baseSha: sha, defaultBranch, github });
    if (pull.base !== baseBranch) {
      throw refuse(`#${number} goes to another branch than the one that forge.yml names.`);
    }
    const workItem = parseWorkItem({ issue, baseSha, ...(await github.issue(issue)) });
    writeFileSync(outFile, `${JSON.stringify(workItem, null, 2)}\n`);
    appendFileSync(
      env.data.GITHUB_OUTPUT,
      `base_sha=${baseSha}\ncommit=${commit}\npull=${number}\n`,
    );
    log(`Commit ${commit} of #${number} is the newest one for issue #${issue}.`);
    return 0;
  } catch (error) {
    const isKnown =
      error instanceof ExplainedError ||
      error instanceof ConfigError ||
      error instanceof WorkItemError;
    log(
      `Error: ${isKnown ? error.message : "Nothing was tested, because GitHub did not give a clear answer. Start this again."}`,
    );
    return 1;
  }
}
