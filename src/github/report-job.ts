import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import {
  BLOCKED_LABEL,
  cleanReason,
  FAILURE_FILE,
  failureComment,
  failureSchema,
} from "../core/failure.js";
import {
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  type TestResults,
  testComment,
  testResultsSchema,
} from "../core/test-report.js";
import { readUntrustedFile } from "../report/untrusted-file.js";
import { createGitHubClient, type ReportGitHub } from "./client.js";

const envSchema = z.object({
  /** The jobs in the order they run, such as "build=success gate=failure". */
  FORGE_JOBS: z.string().regex(/^[a-z]+=[a-z]+( [a-z]+=[a-z]+)*$/),
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_RUN_ATTEMPT: z.string().regex(/^\d+$/),
  GITHUB_RUN_ID: z.string().regex(/^\d+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: z.string().min(1),
});
const eventSchema = z.object({ issue: z.object({ number: z.int().positive() }) });

export type ReportOptions = {
  environment: NodeJS.ProcessEnv;
  /**
   * Where `failure.json` or `run.json` of the job that failed is, if it left one. What `verify`
   * left is in the folder `verify`, so that it cannot replace those.
   */
  folder: string;
  log: (line: string) => void;
  github?: ReportGitHub;
};

/**
 * The `report` job: explains a failed run on the issue, or clears the label after a good one. Tests
 * that failed or gave no results are not a failure of the run, but the issue says so.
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
  const [job, result] =
    env.FORGE_JOBS.split(" ")
      .map((item) => item.split("="))
      .find(([, result]) => result !== "success") ?? [];
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
  const tests = job ? undefined : testComment(readResults(folder), runUrl);
  const calls = job
    ? [
        github.comment(
          issue,
          failureComment({
            job,
            cancelled: result === "cancelled",
            reason: readReason(folder, job, environment),
            runUrl,
          }),
        ),
        github.addLabel(issue, BLOCKED_LABEL),
      ]
    : [github.removeLabel(issue, BLOCKED_LABEL), ...(tests ? [github.comment(issue, tests)] : [])];
  // One call that fails must not stop the other.
  const failed = (await Promise.allSettled(calls)).filter(({ status }) => status === "rejected");
  for (const { reason } of failed as PromiseRejectedResult[]) {
    log(`Error: ${reason instanceof Error ? reason.message : String(reason)}`);
  }
  if (failed.length > 0) return 1;
  log(
    job ? `Issue #${issue} says why ${job} stopped.` : `The run for issue #${issue} is complete.`,
  );
  return 0;
}

/** Code of the agent ran in `verify`, so a file that is not exactly right counts as no results. */
function readResults(folder: string): TestResults {
  try {
    const text = readUntrustedFile(folder, join("verify", RESULTS_FILE), MAX_RESULTS_BYTES);
    return testResultsSchema.parse(JSON.parse(text ?? ""));
  } catch {
    return { problem: "bad_results" };
  }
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
