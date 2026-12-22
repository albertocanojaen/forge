import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { FAILURE_FILE } from "../core/failure.js";
import { runGate } from "../core/gate.js";
import { createGitHubClient } from "./client.js";

const envSchema = z.object({
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  GITHUB_OUTPUT: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_SHA: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  GITHUB_TOKEN: z.string().min(1),
});

/**
 * The `gate` job: writes `work-item.json`, names the agent for the workflow, and gives exit code 0 only when the run may start.
 * Any other exit code stops the jobs that need this one.
 */
export async function gateJob(
  environment: NodeJS.ProcessEnv,
  log: (line: string) => void,
): Promise<number> {
  const outFile = "work-item.json";
  for (const file of [outFile, FAILURE_FILE]) rmSync(file, { force: true });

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

  const result = await runGate({
    event,
    // For an `issues` event this is the last commit of the default branch.
    baseSha: data.GITHUB_SHA,
    github: createGitHubClient({
      apiUrl: data.GITHUB_API_URL,
      repo: data.GITHUB_REPOSITORY,
      token: data.GITHUB_TOKEN,
    }),
  });
  if (!result.allowed) {
    log(result.reason);
    writeFileSync(FAILURE_FILE, JSON.stringify({ reason: result.reason }));
    return 1;
  }
  writeFileSync(outFile, `${JSON.stringify(result.workItem, null, 2)}\n`);
  // The workflow installs this agent and gives it its key. It is one of the names that Forge knows.
  appendFileSync(data.GITHUB_OUTPUT, `agent=${result.runtime}\n`);
  log(`Issue #${result.workItem.issue} may start. Wrote ${outFile}.`);
  return 0;
}
