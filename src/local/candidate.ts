import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type AgentRun, agentRunSchema } from "../core/agent-run.js";
import { type Execution, executionSchema } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { createGit } from "../github/git.js";
import { createPatchRules } from "../github/patch-rules.js";
import { readUntrustedBytes } from "../report/untrusted-file.js";
import type { Workspace } from "./workspace.js";

const PATCH = "changes.patch";
const RUN = "run.json";
/** Forge writes it last, so only a patch that passed every check has one. */
const CANDIDATE = "candidate.json";
const MAX_PATCH = 50_000_000;
const MAX_RUN = 1_000_000;

const artifactSchema = z.strictObject({
  bytes: z.int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const { repository, issue, digest, baseSha, run, attempt, round } = executionSchema.shape;
export const candidateSchema = z.strictObject({
  version: z.literal(1),
  /** Of the request. Nothing that a worker says counts here. */
  identity: z.strictObject({ repository, issue, digest, baseSha, run, attempt, round }),
  patch: artifactSchema,
  run: artifactSchema,
  /** The files that it changes. */
  paths: z.array(z.string()).min(1),
});
/** A patch that Forge checked, and which request it is for. No test ran on it. */
export type Candidate = z.infer<typeof candidateSchema>;
export type LoadedCandidate = { candidate: Candidate; patchFile: string; work: AgentRun };

export const identityOf = (execution: Execution): Candidate["identity"] => ({
  repository: execution.repository,
  issue: execution.issue,
  digest: execution.digest,
  baseSha: execution.baseSha,
  run: execution.run,
  attempt: execution.attempt,
  round: execution.round,
});

export const forgetCandidate = (results: string) =>
  rmSync(join(results, CANDIDATE), { recursive: true, force: true });

export const patchFileOf = ({ results }: Workspace): string => join(results, PATCH);

function readArtifact(folder: string, name: string, maxBytes: number) {
  let bytes: Buffer | undefined;
  try {
    bytes = readUntrustedBytes(folder, name, maxBytes);
  } catch (error) {
    throw refused(`${name}: ${error instanceof Error ? error.message : "it cannot be read."}`);
  }
  if (!bytes?.length) throw refused(`${name} is missing or empty.`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, seen: { bytes: bytes.length, sha256 } };
}

const refused = (why: string) =>
  new ExplainedError(`Forge does not take the result of this run. ${why} Start the story again.`);

function readRun(bytes: Buffer): AgentRun {
  let work: AgentRun;
  try {
    work = agentRunSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    throw refused(`${RUN} is damaged.`);
  }
  if (work.status !== "ok") throw refused(`The agent ended as "${work.status}".`);
  return work;
}

/**
 * Looks at what a run left, in the way of the job that publishes in CI, and writes down what it is.
 * Throws when any part is not right, and then there is no candidate.
 */
export function acceptCandidate(workspace: Workspace, execution: Execution): LoadedCandidate {
  const { root, checkout, results } = workspace;
  const file = join(results, CANDIDATE);
  forgetCandidate(results);
  const run = readArtifact(results, RUN, MAX_RUN);
  const work = readRun(run.bytes);
  const patch = readArtifact(results, PATCH, MAX_PATCH);
  const temp = mkdtempSync(join(root, "check-"));
  try {
    // The bytes that were read, so nothing can change them between the check and the use.
    const patchFile = join(temp, PATCH);
    writeFileSync(patchFile, patch.bytes);
    const gitFolder = join(temp, "git");
    mkdirSync(gitFolder);
    const git = createGit(gitFolder, checkout, "none");
    git.init(execution.baseSha);
    git.fetch([execution.baseSha], { history: false });
    let paths: string[];
    try {
      const { tree, changes } = createPatchRules(git, execution.baseSha).apply(patchFile);
      paths = changes.map(({ path }) => path);
      const again = join(temp, "again.patch");
      git.writePatch(execution.baseSha, tree, again);
      // It names the old content of each file, so a patch for another commit is another text.
      if (!readFileSync(again).equals(patch.bytes)) {
        throw refused("The patch is not for the commit of this run.");
      }
    } catch (error) {
      if (error instanceof ExplainedError) throw error;
      throw refused("The patch does not fit the commit of this run.");
    }
    const candidate = candidateSchema.parse({
      ...{ version: 1, identity: identityOf(execution), patch: patch.seen, run: run.seen, paths },
    });
    const ready = join(temp, CANDIDATE);
    writeFileSync(ready, `${JSON.stringify(candidate, null, 2)}\n`, { flag: "wx" });
    renameSync(ready, file);
    return { candidate, patchFile: patchFileOf(workspace), work };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Reads a candidate again. The files must still be the ones that Forge checked, for this run. */
export function loadCandidate(workspace: Workspace, execution: Execution): LoadedCandidate {
  const { results } = workspace;
  let candidate: Candidate;
  try {
    candidate = candidateSchema.parse(
      JSON.parse(readArtifact(results, CANDIDATE, MAX_RUN).bytes.toString("utf8")),
    );
  } catch {
    throw refused("It has no patch that passed the checks.");
  }
  const run = readArtifact(results, RUN, MAX_RUN);
  const patch = readArtifact(results, PATCH, MAX_PATCH);
  const expected = JSON.stringify([identityOf(execution), candidate.patch, candidate.run]);
  if (JSON.stringify([candidate.identity, patch.seen, run.seen]) !== expected) {
    throw refused("Its files changed after the checks, or are from another run.");
  }
  return { candidate, patchFile: patchFileOf(workspace), work: readRun(run.bytes) };
}
