import { join } from "node:path";
import { type CriterionResult, matchCriteria } from "../core/criteria.js";
import { fingerprintOf } from "../core/environment.js";
import { type Execution, stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { SCREENSHOTS_FILE, type Screenshots, screenshotsSchema } from "../core/screenshots.js";
import {
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  type TestResults,
  testResultsSchema,
} from "../core/test-report.js";
import { proofComment } from "../report/proof-comment.js";
import { readUntrustedFile } from "../report/untrusted-file.js";
import { identityOf, loadCandidate } from "./candidate.js";
import { type Lease, StaleLease } from "./journal.js";
import { readStory, writeWhole } from "./record.js";
import { watchLease } from "./recovery.js";
import {
  digestOfFile,
  type Evidence,
  evidenceFolder,
  evidenceSchema,
  type FailedStage,
  failedStage,
  type VerifyInput,
  verifyCandidate,
} from "./verify.js";
import type { Workspace } from "./workspace.js";

export type LocalEvidence = {
  results: TestResults;
  screenshots: Screenshots | undefined;
  evidence: Evidence | undefined;
  /** Why the results do not count. */
  problem?: string;
};

/**
 * Reads the results of the tests again. They count only for the patch, the story and the commit that
 * they are about. Anything else gives no results, and then no criterion is proven.
 */
export function readEvidence(workspace: Workspace, execution: Execution): LocalEvidence {
  const folder = evidenceFolder(workspace, execution);
  const read = (name: string): unknown =>
    JSON.parse(readUntrustedFile(folder, name, MAX_RESULTS_BYTES) ?? "");
  const none = (problem: string): LocalEvidence => ({
    ...{ results: { problem: "bad_results" }, screenshots: undefined, evidence: undefined },
    problem,
  });
  let evidence: Evidence;
  try {
    evidence = evidenceSchema.parse(read("evidence.json"));
  } catch {
    return none("The tests did not run to their end, or their record is damaged.");
  }
  if (JSON.stringify(evidence.identity) !== JSON.stringify(identityOf(execution))) {
    return none("They are of another run, story or commit.");
  }
  if (evidence.patch !== loadCandidate(workspace, execution).candidate.patch.sha256) {
    return none("They are of another patch.");
  }
  if (evidence.fingerprint !== fingerprintOf(evidence.environment)) {
    return none("Their environment is not the one that they name.");
  }
  const same = (name: string, digest: string) => {
    try {
      return digestOfFile(join(folder, name)) === digest;
    } catch {
      return false;
    }
  };
  let screenshots: Screenshots | undefined;
  try {
    if (same(SCREENSHOTS_FILE, evidence.screenshots)) {
      screenshots = screenshotsSchema.parse(read(SCREENSHOTS_FILE));
    }
  } catch {
    // The proof says that nobody knows them.
  }
  try {
    if (same(RESULTS_FILE, evidence.results)) {
      const results = testResultsSchema.parse(read(RESULTS_FILE));
      return { results, screenshots, evidence };
    }
  } catch {
    // The same as a file that changed.
  }
  return { ...none("The file with them changed after the tests."), screenshots, evidence };
}

export type LocalProof = {
  /** The same text as on a pull request, but it says that it is local. */
  file: string;
  criteria: CriterionResult[];
  failed: FailedStage | undefined;
  evidence: Evidence | undefined;
  results: TestResults;
};

export const proofFile = (workspace: Workspace, execution: Execution) =>
  join(evidenceFolder(workspace, execution), "proof.md");

/** Says what the tests of a local run prove, with the rules and the words of CI. */
export function localProof(workspace: Workspace, execution: Execution): LocalProof {
  const { criteria } = readStory(workspace, execution);
  const { candidate, work } = loadCandidate(workspace, execution);
  const { results, screenshots, evidence, problem } = readEvidence(workspace, execution);
  const { repository, issue, run, baseSha } = execution;
  const text = proofComment({
    ...{ criteria, results, screenshots, run: work },
    local: {
      ...{ repository, issue, run, baseSha, patch: candidate.patch.sha256, problem },
      fingerprint: evidence?.fingerprint ?? "unknown",
    },
  });
  const file = proofFile(workspace, execution);
  writeWhole(file, `${text}\n`);
  return {
    ...{ file, evidence, results, failed: failedStage(results) },
    criteria: matchCriteria(criteria, results, screenshots?.saved ?? []),
  };
}

/**
 * Runs the tests of a patch and says what they prove. When none could run, the patch stays as it
 * was, because the tests cost nothing and can run again.
 */
export async function proveCandidate(
  input: Omit<VerifyInput, "execution"> & { lease: Lease },
): Promise<{ execution: Execution; proof: LocalProof }> {
  const { workspace, lease } = input;
  const watch = watchLease(lease, input.signal);
  // A computer that went off in the middle of the tests leaves it like this.
  if (stateOf(lease.get()) === "verifying") lease.enter("candidate");
  lease.enter("verifying");
  let results: TestResults;
  try {
    results = await verifyCandidate({
      ...{ ...input, execution: lease.get(), signal: watch.signal, look: watch.look },
    });
  } catch (error) {
    if (error instanceof StaleLease) throw error;
    lease.enter("candidate", input.signal?.aborted ? "You stopped the tests." : messageOf(error));
    throw error;
  } finally {
    watch.end();
  }
  const failed = failedStage(results);
  const { stage, reason } = failed ?? {};
  // The proof comes first, so a run that is "verified" always has one.
  const proof = localProof(workspace, lease.get());
  lease.enter(stage === "install" ? "candidate" : "verified", reason);
  return { execution: lease.get(), proof };
}

const messageOf = (error: unknown) =>
  error instanceof ExplainedError ? error.message : "Forge had an error.";
