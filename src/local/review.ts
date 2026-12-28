import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { reviewJob } from "../agent/review-job.js";
import { type Config, parseConfig } from "../core/config.js";
import { costOf } from "../core/cost.js";
import { type Execution, stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { REVIEW_FILE, type Review, reviewSchema } from "../core/review.js";
import { SCREENSHOTS_FILE, SCREENSHOTS_FOLDER } from "../core/screenshots.js";
import { RESULTS_FILE } from "../core/test-report.js";
import type { Run } from "../daemon/run.js";
import { createGit } from "../github/git.js";
import { candidateSchema, identityOf, loadCandidate } from "./candidate.js";
import { type Lease, remainingOf, StaleLease } from "./journal.js";
import { type LocalAgentOptions, workerAgent } from "./local-agent.js";
import { readStory, writeWhole } from "./record.js";
import { watchLease } from "./recovery.js";
import { digestOfFile, evidenceFolder } from "./verify.js";
import { checkOut, checkOutPatch, removeTree, type Workspace } from "./workspace.js";

const savedSchema = z.strictObject({
  version: z.literal(1),
  identity: candidateSchema.shape.identity,
  /** SHA-256 of the patch and of the test results that the reviewer saw. */
  patch: z.string(),
  results: z.string(),
  review: reviewSchema,
});
const NONE: Review = { result: { problem: "no_review" }, costUsd: null };

/** `forge.yml` of the base commit. What the agent changes is never read here. */
export function baseConfig({ checkout }: Workspace, { baseSha }: Execution): Config {
  return parseConfig(createGit(join(checkout, ".git"), "", "").text(baseSha, "forge.yml"));
}
export const asksReview = (workspace: Workspace, execution: Execution): boolean =>
  baseConfig(workspace, execution).review !== false;

const aboutNow = (workspace: Workspace, execution: Execution) => ({
  identity: identityOf(execution),
  patch: loadCandidate(workspace, execution).candidate.patch.sha256,
  results: digestOfFile(join(evidenceFolder(workspace, execution), RESULTS_FILE)),
});

/**
 * The review of exactly this patch and these results. Without a good one it says that there is none,
 * so a person has to look. `undefined` when `forge.yml` does not ask for a review.
 */
export function readReview(workspace: Workspace, execution: Execution): Review | undefined {
  if (!asksReview(workspace, execution)) return undefined;
  try {
    const file = join(evidenceFolder(workspace, execution), REVIEW_FILE);
    const {
      version: _,
      review,
      ...about
    } = savedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    const same = JSON.stringify(about) === JSON.stringify(aboutNow(workspace, execution));
    return same ? review : NONE;
  } catch {
    return NONE;
  }
}

export type ReviewInput = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  workspace: Workspace;
  lease: Lease;
  modelKey: string;
  signal?: AbortSignal | undefined;
  /** Only for tests. */
  agent?: Pick<LocalAgentOptions, "program" | "proxy">;
};

/**
 * Lets a second agent judge the patch: the `review` job of CI, in a worker of its own. It gets the
 * changes and the results of the tests, and nothing that the first agent said. It can only read.
 */
export async function reviewCandidate(input: ReviewInput): Promise<Review> {
  const { run, environment, data, workspace, lease, modelKey, signal } = input;
  const execution = lease.get();
  const { baseSha } = execution;
  const { patchFile } = loadCandidate(workspace, execution);
  const story = readStory(workspace, execution);
  const evidence = evidenceFolder(workspace, execution);
  const mostUsd = remainingOf(lease.entry());
  if (!mostUsd) {
    throw new ExplainedError(
      "There is no review, because nothing is left of the limit of this run, or nobody knows what it cost. A person has to look now.",
    );
  }
  const watch = watchLease(lease, signal);
  const root = mkdtempSync(join(workspace.root, "review-"));
  let isPaid = false;
  try {
    const at = (name: string) => join(root, name);
    for (const name of ["base", "change", "verify"]) mkdirSync(at(name));
    checkOut({ source: workspace.checkout, baseSha, checkout: at("base") });
    checkOutPatch({ source: workspace.checkout, baseSha, checkout: at("change"), patchFile });
    writeFileSync(at("work-item.json"), JSON.stringify(story));
    for (const name of [RESULTS_FILE, SCREENSHOTS_FILE]) {
      cpSync(join(evidence, name), join(at("verify"), name));
    }
    const images = join(evidence, SCREENSHOTS_FOLDER);
    if (existsSync(images)) cpSync(images, at(SCREENSHOTS_FOLDER), { recursive: true });

    lease.enter("reviewing");
    isPaid = true;
    const about = aboutNow(workspace, lease.get());
    let tries = 0;
    const code = await reviewJob({
      environment: {
        ...{ FORGE_BASE: at("base"), FORGE_CHECKOUT: at("change"), ANTHROPIC_API_KEY: modelKey },
        PATH: environment.PATH,
      },
      ...{ folder: root, log: () => {}, mostUsd },
      runAgent: (options) => {
        const { run: number, attempt, round } = execution;
        const id = `${number}-${attempt}-${round}-r${++tries}`;
        return workerAgent({
          ...{ run, environment, data, id, signal: watch.signal, ...input.agent },
        })(options);
      },
    });
    watch.look();
    const review =
      code === 0 ? reviewSchema.parse(JSON.parse(readFileSync(at(REVIEW_FILE), "utf8"))) : NONE;
    const cost = costOf(review);
    lease.spend(cost.whole ? cost.usd : undefined);
    isPaid = false;
    lease.record({
      ...{ run: execution.run, attempt: execution.attempt, round: execution.round, job: "review" },
      ...{ ...cost, used: review.used ?? null, ms: null, proven: null, criteria: null },
      status: "verdicts" in review.result ? "ok" : "failed",
    });
    if (signal?.aborted) {
      lease.enter("verified", "You stopped the review, so there is none.");
      return NONE;
    }
    writeWhole(join(evidence, REVIEW_FILE), JSON.stringify({ version: 1, ...about, review }));
    lease.enter("verified");
    return review;
  } catch (error) {
    if (error instanceof StaleLease) throw error;
    if (isPaid) lease.spend(undefined);
    if (stateOf(lease.get()) === "reviewing") {
      lease.enter("verified", "The review ended with an error, so there is none.");
    }
    throw error;
  } finally {
    watch.end();
    removeTree(root);
  }
}
