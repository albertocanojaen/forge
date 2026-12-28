import { join } from "node:path";
import { z } from "zod";
import { mergeCosts, readCosts } from "../core/cost.js";
import { ExplainedError } from "../core/failure.js";
import { readLocalNote } from "../core/local-note.js";
import { mergeRecords, readRecords } from "../core/run-record.js";
import { SCREENSHOTS_FILE, screenshotsSchema } from "../core/screenshots.js";
import {
  failedStage,
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  type TestResults,
  testResultsSchema,
} from "../core/test-report.js";
import { workItemSchema } from "../core/work-item.js";
import { PROOF_MARKER, proofComment } from "../report/proof-comment.js";
import { readUntrustedJson } from "../report/untrusted-file.js";
import { createGitHubClient, type ReportGitHub, tokenSchema, type VerifyGitHub } from "./client.js";
import { FORGE_AUTHOR, MAX_LIST_BYTES } from "./report-job.js";

const envSchema = z.object({
  /** From `admit`, which asked GitHub about them. */
  FORGE_COMMIT: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  FORGE_PULL: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number),
  /** Ids of artifacts, only for links. Code of the pull request ran in the job that gives them. */
  FORGE_RESULTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  FORGE_SCREENSHOTS: z.string().regex(/^\d+$/).optional().catch(undefined),
  GITHUB_API_URL: z.url(),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_RUN_ATTEMPT: z.string().regex(/^\d+$/),
  GITHUB_RUN_ID: z.string().regex(/^\d+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});

export type ConcludeOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where `work-item.json` and the folder `verify` are. */
  folder: string;
  log: (line: string) => void;
  github?: Pick<ReportGitHub, "listComments" | "comment" | "updateComment"> & VerifyGitHub;
};

/**
 * The `conclude` job: writes what the tests of a commit say on its pull request, over the proof that
 * is there. It gives exit code 0 only when nothing failed and the commit is still the newest one, so
 * the result of the whole run says the same as the comment.
 */
export async function concludeJob(options: ConcludeOptions): Promise<number> {
  const { environment, folder, log } = options;
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const env = parsed.data;
  const { FORGE_COMMIT: commit, FORGE_PULL: number } = env;
  const github =
    options.github ??
    createGitHubClient({
      ...{ apiUrl: env.GITHUB_API_URL, repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN },
    });
  const read = <T>(path: string, maxBytes: number, schema: z.ZodType<T>) =>
    readUntrustedJson(folder, path, maxBytes, schema);
  try {
    const workItem = read("work-item.json", MAX_RESULTS_BYTES, workItemSchema);
    if (!workItem) throw new ExplainedError("work-item.json is missing. Start this again.");
    const results: TestResults = read(
      join("verify", RESULTS_FILE),
      MAX_RESULTS_BYTES,
      testResultsSchema,
    ) ?? { problem: "bad_results" };

    const [comments, pull] = await Promise.all([
      github.listComments(number),
      github.pullRequest(number),
    ]);
    const { sha: head } = pull.head;
    const own = comments.filter(({ author }) => author === FORGE_AUTHOR);
    const old = own.find(({ body }) => body.trimEnd().endsWith(PROOF_MARKER));
    if (head !== commit && old?.body.includes(`\nTested commit: ${head}\n`)) {
      // Somebody ran an old run again.
      throw new ExplainedError(`The comment is about ${head}, which is newer. It stays.`);
    }
    const notes = [pull.body, ...comments.map(({ body }) => body)].flatMap(
      (text) => readLocalNote(text) ?? [],
    );
    const local = notes.findLast((one) => one.commit === commit) ?? notes.at(-1);
    const costs = mergeCosts(old ? readCosts(old.body) : []);
    const page = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
    const link = (id: string | undefined) => id && `${page}/artifacts/${id}`;
    const body = proofComment({
      ...{ criteria: workItem.criteria, results, commit, run: undefined, verifyOnly: true },
      ...(local && { sources: { local, head } }),
      screenshots: read(join("verify", SCREENSHOTS_FILE), MAX_LIST_BYTES, screenshotsSchema),
      runUrl: `${page}/attempts/${env.GITHUB_RUN_ATTEMPT}`,
      resultsUrl: link(env.FORGE_RESULTS),
      screenshotsUrl: link(env.FORGE_SCREENSHOTS),
      // What the story cost is only in these comments.
      ...(old && costs.length > 0 && { costs, records: mergeRecords(readRecords(old.body)) }),
    });
    await (old ? github.updateComment(old.id, body) : github.comment(number, body));

    const problem =
      failedStage(results)?.reason ??
      (pull.open && head === commit ? undefined : `#${number} has another newest commit now.`);
    log(problem ? `Not verified: ${problem}` : `Commit ${commit} of #${number} is verified.`);
    return problem ? 1 : 0;
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
