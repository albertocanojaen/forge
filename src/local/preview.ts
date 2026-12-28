import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { implementJob } from "../agent/implement-job.js";
import { type AgentRun, agentRunSchema } from "../core/agent-run.js";
import {
  advance,
  type Execution,
  type ExecutionState,
  newExecution,
  parseExecution,
  recordOf,
} from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import type { RunRecord } from "../core/run-record.js";
import type { Run } from "../daemon/run.js";
import type { Admitted } from "./admission.js";
import { acceptCandidate, type LoadedCandidate } from "./candidate.js";
import { type LocalAgentOptions, workerAgent } from "./local-agent.js";
import { prepareWorkspace, type Workspace } from "./workspace.js";

const EXECUTION = "execution.json";

/** In one step, so a stop never leaves half of a record. */
export function saveExecution({ results }: Workspace, execution: Execution): void {
  const file = join(results, EXECUTION);
  writeFileSync(`${file}.new`, `${JSON.stringify(execution, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}
export function readExecution({ results }: Workspace): Execution {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(results, EXECUTION), "utf8"));
  } catch {
    throw new ExplainedError("There is no record of this run on this computer.");
  }
  return parseExecution(value);
}

export type PreviewOptions = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  /** A repo on this computer that has the base commit. Nothing in it changes. */
  source: string;
  story: Admitted;
  modelKey: string;
  signal?: AbortSignal | undefined;
  now?: () => number;
  /** Only for tests. */
  agent?: Pick<LocalAgentOptions, "program" | "proxy">;
};
export type Preview = {
  execution: Execution;
  workspace: Workspace;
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
  const { run, environment, data, source, story, modelKey, signal, now = Date.now } = options;
  const { repo: repository, workItem, config } = story;
  let execution = newExecution({
    ...{ repository, mode: "local", runtime: config.agent.runtime, run: now(), workItem },
  });
  const workspace = prepareWorkspace({ data, id: execution, source, baseSha: workItem.baseSha });
  const enter = (to: ExecutionState) => {
    const id = `${execution.attempt}.${execution.events.length}.${to}`;
    execution = advance(execution, { id, to, at: new Date(now()).toISOString() });
    saveExecution(workspace, execution);
  };
  let work: AgentRun | undefined;
  const finish = () => ({
    ...{ execution, workspace },
    record: recordOf(execution, work, { proven: null, criteria: workItem.criteria.length }),
  });
  try {
    writeFileSync(join(workspace.results, "work-item.json"), JSON.stringify(workItem));
    enter("implementing");
    const said: string[] = [];
    await implementJob({
      // Only what this job needs. The login of the person for GitHub is not in it.
      environment: {
        ...{ FORGE_CHECKOUT: workspace.checkout, ANTHROPIC_API_KEY: modelKey },
        PATH: environment.PATH,
      },
      folder: workspace.results,
      log: (line) => said.push(line),
      runAgent: workerAgent({
        ...{ run, environment, data, signal, id: workerIdOf(execution), ...options.agent },
      }),
      now,
    });
    work = readWork(workspace);
    if (signal?.aborted) {
      enter("cancelled");
      return { ...finish(), ok: false, reason: "You stopped the run." };
    }
    if (work?.status !== "ok") {
      enter("failed");
      const reason = work?.summary ?? (said.join("\n") || "The agent did not start.");
      return { ...finish(), ok: false, reason };
    }
    const result = acceptCandidate(workspace, execution);
    enter("candidate");
    return { ...finish(), ok: true, result };
  } catch (error) {
    enter(signal?.aborted ? "cancelled" : "failed");
    if (!(error instanceof ExplainedError)) throw error;
    return { ...finish(), ok: false, reason: error.message };
  }
}

function readWork({ results }: Workspace): AgentRun | undefined {
  try {
    return agentRunSchema.parse(JSON.parse(readFileSync(join(results, "run.json"), "utf8")));
  } catch {
    return undefined;
  }
}
