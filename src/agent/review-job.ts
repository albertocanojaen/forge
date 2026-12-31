import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { z } from "zod";
import { AGENT_SECRETS, readAgentExit } from "../core/agent-run.js";
import { type Config, parseConfig } from "../core/config.js";
import { addCosts, type Cost, costOf } from "../core/cost.js";
import {
  buildReviewPrompt,
  REVIEW_FILE,
  REVIEW_INPUT,
  REVIEW_RULES,
  type Review,
  readVerdicts,
} from "../core/review.js";
import { addTokens, type Used } from "../core/run-record.js";
import {
  SCREENSHOT_LIMITS,
  SCREENSHOTS_FILE,
  SCREENSHOTS_FOLDER,
  screenshotsSchema,
} from "../core/screenshots.js";
import { reviewerFor } from "../core/start-setup.js";
import {
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  testResultsSchema,
  withoutMessages,
} from "../core/test-report.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import { readUntrustedBytes, readUntrustedFile } from "../report/untrusted-file.js";
import {
  attemptOf,
  keyFor,
  limitsOf,
  readRound,
  startAgent,
  writeTokenIn,
} from "./implement-job.js";
import { takeSnapshot } from "./snapshot.js";

const envSchema = z.object({
  /** The checkout of the base commit. The settings come from here and not from the changes. */
  FORGE_BASE: z.string().min(1),
  /** The checkout of the commit that `publish` pushed. Nothing in it is ever run. */
  FORGE_CHECKOUT: z.string().min(1),
  PATH: z.string().min(1),
  /** Only in a later round, which then has its budget in `before`. */
  ROUND: z
    .string()
    .regex(/^(-[23])?$/)
    .default(""),
});
const MAX_DIFF_BYTES = 2_000_000;

export type ReviewOptions = {
  environment: NodeJS.ProcessEnv;
  /**
   * Where `work-item.json` is and `review.json` goes. What `verify` left is in the folders `verify`
   * and `screenshots`.
   */
  folder: string;
  log: (line: string) => void;
  runAgent?: typeof startAgent;
  /** Dollars that are left for it, when that can be less than `forge.yml` allows. */
  mostUsd?: number;
};

/**
 * The `review` job: asks an agent that knows nothing about the first one if each criterion is met.
 * It always writes `review.json`, except when the job itself is set up wrong.
 */
export async function reviewJob(options: ReviewOptions): Promise<number> {
  const { environment, folder, log, runAgent = startAgent, mostUsd = Infinity } = options;
  const outFile = join(folder, REVIEW_FILE);
  rmSync(outFile, { force: true });
  const env = envSchema.safeParse(environment);
  const token = writeTokenIn(environment);
  if (!env.success || token) {
    log(
      token
        ? `Error: ${token} is set, and the reviewer must not get it. Remove it from this job.`
        : "Error: FORGE_BASE, FORGE_CHECKOUT or PATH is missing. Run this in GitHub Actions.",
    );
    return 1;
  }

  const temp = realpathSync(mkdtempSync(join(tmpdir(), "forge-review-")));
  // Every try that started counts, also when it did not say what it cost.
  const costs: Cost[] = [];
  const used: Used[] = [];
  const save = (result: Review["result"]) => {
    const { usd, whole } = addCosts(costs);
    const review: Review = {
      result,
      costUsd: usd > 0 || whole ? usd : null,
      ...(usd > 0 && !whole && { costIncomplete: true }),
      attempt: attemptOf(environment),
      ...(used[0] && { used: { ...used[0], tokens: addTokens(used.map(({ tokens }) => tokens)) } }),
    };
    // The reasons get to the pull request.
    let text = JSON.stringify(review);
    for (const name of Object.values(AGENT_SECRETS)) {
      const secret = environment[name];
      if (secret) text = text.replaceAll(secret, "[model key]");
    }
    writeFileSync(outFile, text);
    log("problem" in result ? `There is no review: ${result.problem}.` : "The review is done.");
    return 0;
  };
  try {
    const workItem = workItemSchema.parse(
      JSON.parse(readFileSync(join(folder, "work-item.json"), "utf8")),
    );
    const { FORGE_BASE: base, FORGE_CHECKOUT: checkout, PATH: path } = env.data;
    const snapshot = takeSnapshot(
      realpathSync(checkout),
      join(temp, "base.git"),
      workItem.baseSha,
      realpathSync(base),
    );
    const config = parseConfig(snapshot.readFile("forge.yml"));
    const reviewer = reviewerFor(config, workItem.setup);
    const round = env.data.ROUND ? readRound(folder) : undefined;
    const modelKey = keyFor(reviewer.runtime, environment);
    const diff = snapshot.diff({ binary: false });
    if (diff.length > MAX_DIFF_BYTES) return save({ problem: "too_large" });
    // Not a checkout, so the reviewer finds no instructions and settings of the repo either.
    const input = join(temp, "input");
    if (!prepare(input, folder, workItem, diff)) return save({ problem: "no_results" });

    const instructionsFile = join(temp, "rules.md");
    writeFileSync(instructionsFile, REVIEW_RULES);
    const most = limitsOf({ ...config, agent: reviewer }, round);
    const limits = halfOf(
      "max_usd" in most ? { ...most, max_usd: Math.min(most.max_usd, mostUsd) } : most,
    );
    let problem: string | undefined;
    for (const attempt of [1, 2]) {
      const home = join(temp, `home-${attempt}`);
      mkdirSync(home);
      const index = costs.push({ usd: 0, whole: false }) - 1;
      const exit = await runAgent({
        ...{ checkout: input, home, instructionsFile, limits, modelKey, path, readOnly: true },
        prompt: buildReviewPrompt(workItem.criteria, problem),
        timeoutMs: limits.timeout_minutes * 60_000,
      });
      const run = readAgentExit(exit, limits);
      costs[index] = costOf(run);
      if (run.used) used.push(run.used);
      if (run.status === "limit_reached") return save({ problem: "limit_reached" });
      const answer =
        run.status === "ok"
          ? readVerdicts(run.summary, workItem.criteria)
          : { problem: "The run ended with an error." };
      if ("verdicts" in answer) return save(answer);
      problem = answer.problem;
      log(`Answer ${attempt} of the reviewer cannot be used. ${problem}`);
    }
    return save({ problem: "bad_answer" });
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return save({ problem: "no_review" });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Writes all that the reviewer gets. Gives `false` when no test ran, so there is nothing to judge. */
function prepare(input: string, folder: string, { criteria }: WorkItem, diff: Buffer): boolean {
  // Code of the agent ran in `verify`, so its files count only when they are exactly right.
  const read = (file: string) =>
    JSON.parse(readUntrustedFile(folder, join("verify", file), MAX_RESULTS_BYTES) ?? "null");
  const results = testResultsSchema.safeParse(read(RESULTS_FILE)).data;
  if (!results || "problem" in results) return false;
  mkdirSync(join(input, REVIEW_INPUT.screenshots), { recursive: true });
  const write = (name: string, content: string | Buffer) =>
    writeFileSync(join(input, name), content);
  write(REVIEW_INPUT.criteria, JSON.stringify(criteria, null, 2));
  write(REVIEW_INPUT.diff, diff);
  // The first agent wrote the tests, so what they say could be a message for the reviewer.
  write(REVIEW_INPUT.results, JSON.stringify(withoutMessages(results.report), null, 2));
  const saved = screenshotsSchema.safeParse(read(SCREENSHOTS_FILE)).data?.saved ?? [];
  for (const [index, path] of saved.entries()) {
    const image = readUntrustedBytes(
      folder,
      join(SCREENSHOTS_FOLDER, path),
      SCREENSHOT_LIMITS.fileBytes,
    );
    // The id stays first in the name, and two folders can have the same name in them.
    const name = basename(path).replace(/^([^.]*)/, `$1-${index + 1}`);
    if (image) write(join(REVIEW_INPUT.screenshots, name), image);
  }
  return true;
}

/** There can be two tries, so together they cost at most what the agent may cost. */
function halfOf(agent: Config["agent"]): Config["agent"] {
  const half = (value: number) => Math.max(1, Math.floor(value / 2));
  const timeout_minutes = half(agent.timeout_minutes);
  switch (agent.runtime) {
    case "claude-code":
      return {
        ...{ ...agent, timeout_minutes, max_usd: agent.max_usd / 2 },
        max_turns: half(agent.max_turns),
      };
    case "copilot":
      // Copilot CLI takes no lower limit than 30.
      return { ...agent, timeout_minutes, max_credits: Math.max(30, half(agent.max_credits)) };
    case "opencode":
      return { ...agent, timeout_minutes, max_steps: half(agent.max_steps) };
    case "codex":
      return { ...agent, timeout_minutes, max_tokens: half(agent.max_tokens) };
  }
}
