import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { implementJob } from "../agent/implement-job.js";
import { type AgentRun, agentRunSchema } from "../core/agent-run.js";
import { type Execution, recordOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { BEFORE, ROUND_FILE, type Round } from "../core/rounds.js";
import type { RunRecord } from "../core/run-record.js";
import type { Run } from "../daemon/run.js";
import type { Admitted } from "./admission.js";
import { acceptCandidate, forgetCandidate, type LoadedCandidate } from "./candidate.js";
import { type Lease, StaleLease } from "./journal.js";
import { type LocalAgentOptions, workerAgent } from "./local-agent.js";
import { saveStory } from "./record.js";
import { watchLease } from "./recovery.js";
import {
  checkOut,
  prepareWorkspace,
  removeTree,
  type Workspace,
  workspaceOf,
} from "./workspace.js";

export type PreviewOptions = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  /** A repo on this computer that has the base commit. Nothing in it changes. */
  source: string;
  story: Admitted;
  /** Of a run that was claimed for this story. */
  lease: Lease;
  modelKey: string;
  /** What a later round works on. It goes on from the patch of the round before. */
  round?: Round | undefined;
  signal?: AbortSignal | undefined;
  now?: () => number;
  /** Only for tests. */
  agent?: Pick<LocalAgentOptions, "program" | "proxy">;
};
export type Preview = {
  execution: Execution;
  /** What the agent did, in the format of CI. */
  record: RunRecord;
} & ({ ok: true; result: LoadedCandidate } | { ok: false; reason: string });

/** What the worker of an attempt is called in systemd. */
export const workerIdOf = ({ run, attempt, round }: Execution) => `${run}-${attempt}-${round}`;

/**
 * Lets the agent work on an approved story, in a worker, and checks what it leaves. It does not run
 * the tests, and it writes nothing to GitHub or to the repo of the person.
 */
export async function preview(options: PreviewOptions): Promise<Preview> {
  const { run, environment, data, source, story, lease, modelKey, signal, now, round } = options;
  const watch = watchLease(lease, signal);
  const { workItem } = story;
  const { get } = lease;
  let workspace: Workspace | undefined;
  let work: AgentRun | undefined;
  let hasStarted = false;
  const finish = () => {
    const record = recordOf(get(), work, { proven: null, criteria: workItem.criteria.length });
    if (hasStarted) lease.record(record);
    return { execution: get(), record };
  };
  /** What it cost counts also when nobody knows it, because then nothing more may be spent. */
  let isPaid = false;
  const pay = () => {
    if (isPaid) lease.spend(work && !work.costIncomplete ? (work.costUsd ?? undefined) : undefined);
    isPaid = false;
  };
  const stopped = () => {
    lease.enter("cancelled", "You stopped the run.");
    return { ...finish(), ok: false as const, reason: "You stopped the run." };
  };
  try {
    if (round) {
      workspace = workspaceOf(data, get());
      prepareRound(workspace, { source, baseSha: workItem.baseSha, round });
    } else {
      workspace = prepareWorkspace({ data, id: get(), source, baseSha: workItem.baseSha });
      saveStory(workspace, workItem);
    }
    lease.enter("implementing");
    isPaid = true;
    hasStarted = true;
    const said: string[] = [];
    await implementJob({
      // Only what this job needs. The login of the person for GitHub is not in it.
      environment: {
        ...{ FORGE_CHECKOUT: workspace.checkout, ANTHROPIC_API_KEY: modelKey },
        PATH: environment.PATH,
        ...(round && { ROUND: `-${get().round}` }),
      },
      folder: workspace.results,
      packages: false,
      log: (line) => said.push(line),
      runAgent: workerAgent({
        ...{ run, environment, data, id: workerIdOf(get()), signal: watch.signal },
        ...options.agent,
      }),
      ...(now && { now }),
    });
    work = readWork(workspace);
    pay();
    if (signal?.aborted) return stopped();
    if (work?.status !== "ok") {
      const why = work?.summary ?? (said.join("\n") || "The agent did not start.");
      const reason =
        work?.status === "asked"
          ? `The agent wrote no code, because it has questions about the criteria.\n\n${why}\n\nCorrect the criteria in the text of the issue, and start the story again.`
          : why;
      lease.enter("failed", reason);
      return { ...finish(), ok: false, reason };
    }
    const result = acceptCandidate(workspace, get());
    lease.enter("candidate");
    return { ...finish(), ok: true, result };
  } catch (error) {
    if (error instanceof StaleLease) throw error;
    pay();
    if (signal?.aborted) return stopped();
    lease.enter("failed", error instanceof ExplainedError ? error.message : "Forge had an error.");
    if (!(error instanceof ExplainedError)) throw error;
    return { ...finish(), ok: false, reason: error.message };
  } finally {
    watch.end();
  }
}

/**
 * Makes a workspace ready for one more round. The patch of the round before goes to the agent and
 * counts no more: its record is gone, so nothing can test, review or publish it.
 */
function prepareRound(
  { checkout, results }: Workspace,
  { source, baseSha, round }: { source: string; baseSha: string; round: Round },
) {
  const before = join(results, BEFORE);
  rmSync(before, { recursive: true, force: true });
  mkdirSync(before);
  forgetCandidate(results);
  renameSync(join(results, "changes.patch"), join(before, "changes.patch"));
  writeFileSync(join(before, ROUND_FILE), JSON.stringify(round));
  removeTree(checkout);
  mkdirSync(checkout);
  checkOut({ source, baseSha, checkout });
}

function readWork({ results }: Workspace): AgentRun | undefined {
  try {
    return agentRunSchema.parse(JSON.parse(readFileSync(join(results, "run.json"), "utf8")));
  } catch {
    return undefined;
  }
}
