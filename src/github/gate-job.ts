import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { FAILURE_FILE } from "../core/failure.js";
import { runGate } from "../core/gate.js";
import { workBranch } from "../core/open-pulls.js";
import type { WorkItem } from "../core/work-item.js";
import { createApi } from "./api.js";
import { openBlockersHere } from "./blockers.js";
import { createGitHubClient, tokenSchema } from "./client.js";
import { writeEarlierWork } from "./earlier-work.js";
import { createGit } from "./git.js";
import { readTries } from "./suggest.js";

const envSchema = z.object({
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_OUTPUT: z.string().min(1),
  /** For an `issues` event this is the default branch, and GITHUB_SHA its last commit. */
  GITHUB_REF_NAME: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_SHA: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});
const EARLIER_FILE = "changes.patch";

/**
 * The `gate` job: writes `work-item.json`, the base of the run and the agent for the workflow, and
 * gives exit code 0 only when the run may start. `changes.patch` is there when the agent goes on from
 * its earlier work.
 * Any other exit code stops the jobs that need this one.
 */
export async function gateJob(
  environment: NodeJS.ProcessEnv,
  log: (line: string) => void,
): Promise<number> {
  const outFile = "work-item.json";
  for (const file of [outFile, EARLIER_FILE, FAILURE_FILE]) rmSync(file, { force: true });

  const env = envSchema.safeParse(environment);
  if (!env.success) {
    const names = env.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const { data } = env;
  let event: unknown;
  try {
    event = JSON.parse(readFileSync(data.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    log("Error: the file in GITHUB_EVENT_PATH is not readable JSON. Run this in GitHub Actions.");
    return 1;
  }

  const api = createApi({ token: async () => data.GITHUB_TOKEN });
  const result = await runGate({
    event,
    baseSha: data.GITHUB_SHA,
    defaultBranch: data.GITHUB_REF_NAME,
    tries: () => readTries(api, data.GITHUB_REPOSITORY, Date.now()),
    github: {
      ...createGitHubClient({
        apiUrl: data.GITHUB_API_URL,
        repo: data.GITHUB_REPOSITORY,
        token: data.GITHUB_TOKEN,
      }),
      openBlockers: (body) => openBlockersHere(api, data.GITHUB_REPOSITORY, body),
    },
  });
  if (!result.allowed) {
    log(result.reason);
    writeFileSync(FAILURE_FILE, JSON.stringify({ reason: result.reason }));
    return 1;
  }
  writeFileSync(outFile, `${JSON.stringify(result.workItem, null, 2)}\n`);
  // The other jobs use this commit and not the one of the event or the newest one of the branch. The
  // workflow installs this agent and gives it its key. It is one of the names that Forge knows.
  const { baseBranch, runtime, review, budget, stronger, workItem } = result;
  appendFileSync(
    data.GITHUB_OUTPUT,
    `base_sha=${workItem.baseSha}\nbase_branch=${baseBranch}\nagent=${runtime}\nreview=${review}\nbudget=${budget ?? ""}\nstronger=${stronger}\n`,
  );
  if (result.goOn) saveEarlierWork(data, workItem, log);
  log(`Issue #${result.workItem.issue} may start. Wrote ${outFile}.`);
  return 0;
}

/** Without the earlier work, the agent can still do the whole story, so no problem here stops the run. */
function saveEarlierWork(
  env: Pick<z.infer<typeof envSchema>, "GITHUB_REPOSITORY" | "GITHUB_SERVER_URL" | "GITHUB_TOKEN">,
  workItem: WorkItem,
  log: (line: string) => void,
) {
  const folder = mkdtempSync(join(tmpdir(), "forge-gate-"));
  try {
    const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}.git`;
    const git = createGit(folder, url, env.GITHUB_TOKEN);
    const found = writeEarlierWork(
      git,
      workItem,
      workBranch(workItem.issue),
      resolve(EARLIER_FILE),
    );
    log(
      found
        ? "The agent goes on from its earlier work."
        : "The agent starts over, because its earlier work is not there or does not fit the base any more.",
    );
  } catch (error) {
    rmSync(EARLIER_FILE, { force: true });
    log(
      `The agent starts over, because Forge could not read its earlier work: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
