import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import { CREDITS_PER_USD, costOf } from "../core/cost.js";
import { cleanMessage } from "../core/failure.js";
import { REVIEW_FILE, reviewSchema } from "../core/review.js";
import {
  BEFORE,
  FEWEST_CREDITS,
  findingsOf,
  nextRound,
  ROUND_FILE,
  roundSchema,
} from "../core/rounds.js";
import { MAX_RESULTS_BYTES, RESULTS_FILE, testResultsSchema } from "../core/test-report.js";
import { readUntrustedFile } from "./untrusted-file.js";

const envSchema = z.object({
  /** Dollars for all rounds, from `gate`. */
  FORGE_BUDGET: z.coerce.number().positive(),
  /** How `review` ended, which is "skipped" when the repo did not ask for one. */
  FORGE_REVIEW: z.string().regex(/^[a-z]+$/),
  /** "true" when `forge.yml` has a stronger setup for the later rounds. From `gate`. */
  FORGE_STRONGER: z.string().default(""),
  /** Empty in the first round. */
  ROUND: z.string().regex(/^(-[23])?$/),
  GITHUB_OUTPUT: z.string().min(1),
});

export type JudgeOptions = {
  environment: NodeJS.ProcessEnv;
  /** What the other jobs left is in the folders `work`, `verify`, `review` and `before`. */
  folder: string;
  log: (line: string) => void;
};

/**
 * The `judge` job: says if the agent works on the story once more, and writes `round.json` for that.
 * Whatever is missing here, the run goes on to a person.
 */
export function judgeJob({ environment, folder, log }: JudgeOptions): number {
  const file = join(folder, ROUND_FILE);
  rmSync(file, { force: true });
  const env = envSchema.safeParse(environment);
  if (!env.success) {
    const names = env.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const { FORGE_BUDGET: budget, FORGE_REVIEW, FORGE_STRONGER, ROUND, GITHUB_OUTPUT } = env.data;
  // Code of the agent ran in `verify`, so a file counts only when it is exactly right.
  const read = <T>(path: string, schema: z.ZodType<T>): T | undefined => {
    try {
      return schema.parse(JSON.parse(readUntrustedFile(folder, path, MAX_RESULTS_BYTES) ?? ""));
    } catch {
      return undefined;
    }
  };
  const run = read(join("work", "run.json"), agentRunSchema);
  const results = read(join("verify", RESULTS_FILE), testResultsSchema);
  const review = read(join("review", REVIEW_FILE), reviewSchema);
  const reviewed = FORGE_REVIEW !== "skipped";
  const left = ROUND ? read(join(BEFORE, ROUND_FILE), roundSchema)?.left : budget;
  const judged = nextRound({
    budget,
    left: left ?? 0,
    costs: [costOf(run), ...(reviewed ? [costOf(review)] : [])],
    findings: findingsOf(results, review, cleanMessage),
    stronger: FORGE_STRONGER === "true",
    // Half is for the review, and that half is for two tries. Each one needs the fewest credits.
    ...(run?.used?.runtime === "copilot" && {
      least: (FEWEST_CREDITS / CREDITS_PER_USD) * (reviewed ? 4 : 1),
    }),
  });
  // Without the file of the round before, nobody knows what is left.
  const short = judged === "too_little" && left !== undefined;
  const next = judged === "too_little" ? undefined : judged;
  if (next) writeFileSync(file, JSON.stringify(next));
  appendFileSync(GITHUB_OUTPUT, `again=${next !== undefined}\n${short ? "short=true\n" : ""}`);
  log(
    next
      ? `The agent works on ${next.findings.length} open points, with $${next.left.toFixed(2)} left.`
      : "There is no further round. Nothing is open, or the rest of the budget is unknown or too small.",
  );
  return 0;
}
