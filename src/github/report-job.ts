import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import { addCosts, costOf, mergeCosts, type RunCost, readCosts } from "../core/cost.js";
import { matchCriteria } from "../core/criteria.js";
import {
  BLOCKED_LABEL,
  cleanReason,
  ExplainedError,
  FAILURE_FILE,
  failureComment,
  failureSchema,
} from "../core/failure.js";
import { REVIEW_FILE, type Review, reviewSchema } from "../core/review.js";
import { findingsOf } from "../core/rounds.js";
import { mergeRecords, type RunRecord, readRecords } from "../core/run-record.js";
import { SCREENSHOTS_FILE, screenshotsSchema } from "../core/screenshots.js";
import { MAX_RESULTS_BYTES, RESULTS_FILE, testResultsSchema } from "../core/test-report.js";
import { workItemSchema } from "../core/work-item.js";
import { PROOF_MARKER, proofComment } from "../report/proof-comment.js";
import { readUntrustedJson } from "../report/untrusted-file.js";
import { createGitHubClient, type ReportGitHub, tokenSchema } from "./client.js";

// More than the largest list that the schema of the screenshots allows.
export const MAX_LIST_BYTES = 2_000_000;
/** Who writes with the token of the workflow. People cannot have a name with brackets. */
export const FORGE_AUTHOR = "github-actions[bot]";

const envSchema = z.object({
  /** The jobs in the order they run, such as "build=success gate=failure". */
  FORGE_JOBS: z.string().regex(/^[a-z]+=[a-z]+( [a-z]+=[a-z]+)*$/),
  /** How `review` ended. Not one of the jobs above, because the proof is useful without it. */
  FORGE_REVIEW: z
    .string()
    .regex(/^[a-z]*$/)
    .optional(),
  /** "true" when `judge` started no stronger round, because too little money was left. */
  FORGE_SHORT: z.string().default(""),
  /** From `publish`, so empty when the run stopped before its end. */
  FORGE_COMMIT: z.string().regex(/^([0-9a-f]{40}([0-9a-f]{24})?)?$/),
  FORGE_PULL: z.string().regex(/^([1-9]\d*)?$/),
  /** Ids of artifacts, only for links. Code of the agent ran in the job that gives them. */
  FORGE_RESULTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  FORGE_SCREENSHOTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_OUTPUT: z.string().optional(),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_RUN_ATTEMPT: z.string().regex(/^\d+$/),
  GITHUB_RUN_ID: z.string().regex(/^\d+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});

/** One round, such as "implement=success publish=success … pull=41". A job that did not run gave no values. */
const laterSchema = z
  .string()
  .default("implement=skipped")
  .transform((text) => Object.fromEntries(text.split(" ").map((item) => item.split("="))))
  .pipe(
    z.object({
      implement: z.string(),
      verify: z.string().default("skipped"),
      review: z.string().default(""),
      commit: envSchema.shape.FORGE_COMMIT.default(""),
      pull: envSchema.shape.FORGE_PULL.default(""),
      results: envSchema.shape.FORGE_RESULTS,
      screenshots: envSchema.shape.FORGE_SCREENSHOTS,
    }),
  );
const fullSchema = envSchema.extend({ FORGE_ROUND_2: laterSchema, FORGE_ROUND_3: laterSchema });
type Environment = z.infer<typeof fullSchema>;
/** What a round left: the first one in the folder of the job, and the others each in their own. */
type Round = z.infer<typeof laterSchema> & { number: number; folder: string };

/** All rounds that started, the first one first. */
function roundsOf(env: Environment, folder: string): [Round, ...Round[]] {
  const first = {
    number: 1,
    folder,
    implement: /(^| )implement=skipped( |$)/.test(env.FORGE_JOBS) ? "skipped" : "",
    verify: "",
    review: env.FORGE_REVIEW ?? "",
    commit: env.FORGE_COMMIT,
    pull: env.FORGE_PULL,
    results: env.FORGE_RESULTS,
    screenshots: env.FORGE_SCREENSHOTS,
  };
  const later = [env.FORGE_ROUND_2, env.FORGE_ROUND_3].map((round, i) => ({
    ...round,
    number: i + 2,
    folder: join(folder, `round-${i + 2}`),
  }));
  return [first, ...later.filter(({ implement }) => implement !== "skipped")];
}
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
  const parsed = fullSchema.safeParse(environment);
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
  const asked = job === "implement" && reason !== undefined && hasAsked(folder);
  const rounds = roundsOf(env, folder);
  // The newest one whose work is on the pull request. An older proof would be about another commit.
  const last = rounds.findLast(({ commit, number }) => commit && number > 1) ?? rounds[0];
  if (!job && last.number > 1 && last.verify !== "success") {
    [job, result] = [`verify${last.number}`, last.verify];
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "stopped=true\n");
  }
  const records = recordsOf(env, folder, rounds);
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  // A job that did not start cost nothing, and an earlier attempt has paid its own.
  const paid = records.filter((one) => one.attempt === attempt);
  const cost: RunCost = { run: Number(env.GITHUB_RUN_ID), attempt, ...addCosts(paid) };
  if (!job) {
    try {
      await postProof(github, { environment, folder, issue, runUrl, cost, records, rounds, last });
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
            records,
            asked,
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
  run: {
    environment: NodeJS.ProcessEnv;
    folder: string;
    issue: number;
    runUrl: string;
    cost: RunCost;
    records: RunRecord[];
    rounds: Round[];
    last: Round;
  },
) {
  const { environment, folder, issue, runUrl, cost, records, rounds, last } = run;
  const { commit, pull } = last;
  const workItem = readUntrustedJson(folder, "work-item.json", MAX_RESULTS_BYTES, workItemSchema);
  if (!commit || !pull || workItem?.issue !== issue) {
    throw new Error("The pull request, its commit or a good work-item.json is missing.");
  }
  const results = join("verify", RESULTS_FILE);
  const screenshots = join("verify", SCREENSHOTS_FILE);
  const artifact = (id: string | undefined) =>
    id && `${runUrl.replace(/\/attempts\/\d+$/, "")}/artifacts/${id}`;
  // "skipped" means that the repo did not turn the review on.
  const review: Review | undefined = /^(skipped)?$/.test(last.review)
    ? undefined
    : (readUntrustedJson(
        last.folder,
        join("review", REVIEW_FILE),
        MAX_RESULTS_BYTES,
        reviewSchema,
      ) ?? {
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
  const earlier = [...(onIssue ?? []), ...(old ? [old] : [])].map(({ body }) => body);
  // Code of the agent ran in `verify`, so a file that is not exactly right does not count.
  const tested = readUntrustedJson(last.folder, results, MAX_RESULTS_BYTES, testResultsSchema);
  const worked = readUntrustedJson(last.folder, "run.json", MAX_RESULTS_BYTES, agentRunSchema);
  const body = proofComment({
    answer: worked && cleanReason(worked.summary, environment),
    ...(rounds.length > 1 && {
      rounds: {
        shown: last.number,
        stopped: rounds.find(({ number }) => number > last.number)?.number,
        cost,
        open: findingsOf(tested, review),
      },
    }),
    review,
    decision: workItem.decision,
    ...(workItem.setup?.by === "trial" && { trial: workItem.setup.agent }),
    short: environment.FORGE_SHORT === "true",
    costs: mergeCosts([...earlier.flatMap(readCosts), cost]),
    records: mergeRecords([...earlier.flatMap(readRecords), ...records]),
    criteria: workItem.criteria,
    results: tested ?? { problem: "bad_results" },
    screenshots: readUntrustedJson(last.folder, screenshots, MAX_LIST_BYTES, screenshotsSchema),
    run: worked,
    commit,
    runUrl,
    resultsUrl: artifact(last.results),
    screenshotsUrl: artifact(last.screenshots),
  });
  await (old ? github.updateComment(old.id, body) : github.comment(Number(pull), body));
}

/**
 * What each agent did and cost, in all rounds. "Re-run failed jobs" uses the files of jobs that ended
 * well in an earlier attempt again. They keep that attempt, and get what the tests prove now.
 */
function recordsOf(env: Environment, folder: string, rounds: Round[]): RunRecord[] {
  const run = Number(env.GITHUB_RUN_ID);
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  const workItem = readUntrustedJson(folder, "work-item.json", MAX_RESULTS_BYTES, workItemSchema);
  const { criteria: story, setup } = workItem ?? {};
  return rounds.flatMap(({ number: round, folder, implement, review }): RunRecord[] => {
    const work = readUntrustedJson(folder, "run.json", MAX_RESULTS_BYTES, agentRunSchema);
    const judged = readUntrustedJson(
      folder,
      join("review", REVIEW_FILE),
      MAX_RESULTS_BYTES,
      reviewSchema,
    );
    const results = join("verify", RESULTS_FILE);
    const tested = readUntrustedJson(folder, results, MAX_RESULTS_BYTES, testResultsSchema);
    const proven =
      story && tested && "report" in tested
        ? matchCriteria(story, tested, []).filter(({ status }) => status === "proven").length
        : null;
    const worked: RunRecord = {
      ...{ run, attempt: work?.attempt ?? attempt, round, job: "implement", ...costOf(work) },
      used: work?.used ?? null,
      status: work?.status ?? null,
      ms: work?.durationMs ?? null,
      proven,
      criteria: story?.length ?? null,
      ...(setup && { by: setup.by }),
      ...(tested?.tools && { tools: tested.tools }),
      ...(work?.steps !== undefined && { steps: work.steps }),
      ...(work?.brief && { brief: work.brief }),
      ...(work?.left_out && { left_out: work.left_out }),
    };
    const reviewed: RunRecord = {
      ...{ run, attempt: judged?.attempt ?? attempt, round, job: "review", ...costOf(judged) },
      used: judged?.used ?? null,
      status: judged ? ("verdicts" in judged.result ? "ok" : "failed") : null,
      ...{ ms: null, proven: null, criteria: null },
    };
    return [
      ...(implement === "skipped" ? [] : [worked]),
      ...(/^(skipped)?$/.test(review) ? [] : [reviewed]),
    ];
  });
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
    // All questions must fit, because a person answers them together.
    if (status === "asked") return cleanReason(summary, environment, 8_000);
    const text = cleanReason(summary, environment);
    if (status !== "no_changes") return text;
    return text ? `The agent changed nothing. It said:\n\n${text}` : "The agent changed nothing.";
  } catch {
    return undefined;
  }
}

const hasAsked = (folder: string) =>
  readUntrustedJson(folder, "run.json", MAX_RESULTS_BYTES, agentRunSchema)?.status === "asked";
