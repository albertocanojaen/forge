import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import { addCosts, costOf, mergeCosts, type RunCost, readCosts, type Spent } from "../core/cost.js";
import {
  BLOCKED_LABEL,
  cleanReason,
  ExplainedError,
  FAILURE_FILE,
  failureComment,
  failureSchema,
} from "../core/failure.js";
import { REVIEW_FILE, type Review, reviewSchema } from "../core/review.js";
import { SCREENSHOTS_FILE, screenshotsSchema } from "../core/screenshots.js";
import { MAX_RESULTS_BYTES, RESULTS_FILE, testResultsSchema } from "../core/test-report.js";
import { workItemSchema } from "../core/work-item.js";
import { PROOF_MARKER, proofComment } from "../report/proof-comment.js";
import { readUntrustedFile } from "../report/untrusted-file.js";
import { createGitHubClient, type ReportGitHub, tokenSchema } from "./client.js";

// More than the largest list that the schema of the screenshots allows.
const MAX_LIST_BYTES = 2_000_000;
/** Who writes with the token of the workflow. People cannot have a name with brackets. */
const FORGE_AUTHOR = "github-actions[bot]";

const envSchema = z.object({
  /** The jobs in the order they run, such as "build=success gate=failure". */
  FORGE_JOBS: z.string().regex(/^[a-z]+=[a-z]+( [a-z]+=[a-z]+)*$/),
  /** How `review` ended. Not one of the jobs above, because the proof is useful without it. */
  FORGE_REVIEW: z
    .string()
    .regex(/^[a-z]*$/)
    .optional(),
  /** From `publish`, so empty when the run stopped before its end. */
  FORGE_COMMIT: z.string().regex(/^([0-9a-f]{40}([0-9a-f]{24})?)?$/),
  FORGE_PULL: z.string().regex(/^([1-9]\d*)?$/),
  /** Ids of artifacts, only for links. Code of the agent ran in the job that gives them. */
  FORGE_RESULTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  FORGE_SCREENSHOTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_RUN_ATTEMPT: z.string().regex(/^\d+$/),
  GITHUB_RUN_ID: z.string().regex(/^\d+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});
type Environment = z.infer<typeof envSchema>;
const eventSchema = z.object({ issue: z.object({ number: z.int().positive() }) });

export type ReportOptions = {
  environment: NodeJS.ProcessEnv;
  /**
   * Where `work-item.json`, `run.json` and the `failure.json` of a job that failed are, if they
   * exist. What `verify` and `review` left is in folders with those names, so that it cannot replace
   * them.
   */
  folder: string;
  log: (line: string) => void;
  github?: ReportGitHub;
};

/**
 * The `report` job: explains a failed run on the issue, or posts the proof on the pull request and
 * clears the label after a good one. Tests that failed or gave no results are not a failure of the
 * run, but the proof says so.
 */
export async function reportJob(options: ReportOptions): Promise<number> {
  const { environment, folder, log } = options;
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const env = parsed.data;
  let issue: number;
  try {
    issue = eventSchema.parse(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"))).issue.number;
  } catch {
    log("Error: the file in GITHUB_EVENT_PATH has no issue. Run this in GitHub Actions.");
    return 1;
  }
  const github =
    options.github ??
    createGitHubClient({
      apiUrl: env.GITHUB_API_URL,
      repo: env.GITHUB_REPOSITORY,
      token: env.GITHUB_TOKEN,
    });

  // Each job needs the ones before it, so the first one without success is the cause.
  let [job, result] =
    env.FORGE_JOBS.split(" ")
      .map((item) => item.split("="))
      .find(([, result]) => result !== "success") ?? [];
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
  let reason = job && readReason(folder, job, environment);
  const cost = costOfRun(env, folder);
  if (!job) {
    try {
      await postProof(github, env, folder, issue, runUrl, cost);
    } catch (error) {
      // Without the proof the run did not do its work, so the issue has to say that.
      log(`Error: ${messageOf(error)}`);
      job = "report";
      reason = error instanceof ExplainedError ? error.message : undefined;
    }
  }
  const calls = job
    ? [
        github.comment(
          issue,
          failureComment({
            job,
            cancelled: result === "cancelled",
            reason,
            runUrl,
            cost,
          }),
        ),
        github.addLabel(issue, BLOCKED_LABEL),
      ]
    : [github.removeLabel(issue, BLOCKED_LABEL)];
  // One call that fails must not stop the other.
  const failed = (await Promise.allSettled(calls)).filter(({ status }) => status === "rejected");
  for (const { reason } of failed as PromiseRejectedResult[]) {
    log(`Error: ${messageOf(reason)}`);
  }
  if (failed.length > 0 || job === "report") return 1;
  log(
    job ? `Issue #${issue} says why ${job} stopped.` : `The run for issue #${issue} is complete.`,
  );
  return 0;
}

/** Writes the proof on the pull request, over the proof of an earlier run if there is one. */
async function postProof(
  github: ReportGitHub,
  env: Environment,
  folder: string,
  issue: number,
  runUrl: string,
  cost: RunCost,
) {
  const { FORGE_COMMIT: commit, FORGE_PULL: pull, FORGE_RESULTS, FORGE_SCREENSHOTS } = env;
  const workItem = readFile(folder, "work-item.json", MAX_RESULTS_BYTES, workItemSchema);
  if (!commit || !pull || workItem?.issue !== issue) {
    throw new Error("The pull request, its commit or a good work-item.json is missing.");
  }
  const results = join("verify", RESULTS_FILE);
  const screenshots = join("verify", SCREENSHOTS_FILE);
  const artifact = (id: string | undefined) =>
    id && `${runUrl.replace(/\/attempts\/\d+$/, "")}/artifacts/${id}`;
  // "skipped" means that the repo did not turn the review on.
  const review: Review | undefined = /^(skipped)?$/.test(env.FORGE_REVIEW ?? "")
    ? undefined
    : (readFile(folder, join("review", REVIEW_FILE), MAX_RESULTS_BYTES, reviewSchema) ?? {
        result: { problem: "no_review" },
        costUsd: null,
      });
  // Anybody can write the marker, and other workflows write with the same name.
  const [onPull, onIssue] = await Promise.all(
    [Number(pull), issue].map(async (number) =>
      (await github.listComments(number)).filter(({ author }) => author === FORGE_AUTHOR),
    ),
  );
  const old = onPull?.find(({ body }) => body.trimEnd().endsWith(PROOF_MARKER));
  const earlier = [...(onIssue ?? []), ...(old ? [old] : [])].flatMap(({ body }) =>
    readCosts(body),
  );
  const body = proofComment({
    review,
    costs: mergeCosts([...earlier, cost]),
    criteria: workItem.criteria,
    // Code of the agent ran in `verify`, so a file that is not exactly right does not count.
    results: readFile(folder, results, MAX_RESULTS_BYTES, testResultsSchema) ?? {
      problem: "bad_results",
    },
    screenshots: readFile(folder, screenshots, MAX_LIST_BYTES, screenshotsSchema),
    run: readFile(folder, "run.json", MAX_RESULTS_BYTES, agentRunSchema),
    commit,
    runUrl,
    resultsUrl: artifact(FORGE_RESULTS),
    screenshotsUrl: artifact(FORGE_SCREENSHOTS),
  });
  await (old ? github.updateComment(old.id, body) : github.comment(Number(pull), body));
}

/** What this attempt cost. A job that did not start cost nothing. */
function costOfRun(env: Environment, folder: string): RunCost {
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  const paid = (file: (Spent & { attempt?: number | undefined }) | undefined) =>
    // "Re-run failed jobs" uses the files of jobs that ended well in an earlier attempt again.
    file?.attempt !== undefined && file.attempt !== attempt ? [] : [costOf(file)];
  const work = /(^| )implement=skipped( |$)/.test(env.FORGE_JOBS)
    ? []
    : paid(readFile(folder, "run.json", MAX_RESULTS_BYTES, agentRunSchema));
  const review = /^(skipped)?$/.test(env.FORGE_REVIEW ?? "")
    ? []
    : paid(readFile(folder, join("review", REVIEW_FILE), MAX_RESULTS_BYTES, reviewSchema));
  return { run: Number(env.GITHUB_RUN_ID), attempt, ...addCosts([...work, ...review]) };
}

function readFile<T>(folder: string, path: string, maxBytes: number, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(readUntrustedFile(folder, path, maxBytes) ?? ""));
  } catch {
    return undefined;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The reason that a job left in a file. The file can be missing, and its text is untrusted. */
function readReason(folder: string, job: string, environment: NodeJS.ProcessEnv) {
  // This job leaves no reason, and code of the agent ran in it.
  if (job === "verify") return undefined;
  try {
    const read = (file: string): unknown => JSON.parse(readFileSync(join(folder, file), "utf8"));
    if (job !== "implement") return cleanReason(failureSchema.parse(read(FAILURE_FILE)).reason);
    const { status, summary } = agentRunSchema.parse(read("run.json"));
    if (status === "ok") return undefined;
    const text = cleanReason(summary, environment);
    if (status !== "no_changes") return text;
    return text ? `The agent changed nothing. It said:\n\n${text}` : "The agent changed nothing.";
  } catch {
    return undefined;
  }
}
