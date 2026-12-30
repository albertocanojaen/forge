import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isOver, stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import type { Run } from "../daemon/run.js";
import type { RepoList } from "../server/repo-list.js";
import { type Entry, type Journal, type Lease, noRun, StaleLease } from "./journal.js";
import { forgetSources } from "./source.js";
import { liveWorkers, stopWorker } from "./worker.js";
import { attemptsFolder, disposeWorkspace } from "./workspace.js";

/** How often a process looks if somebody took its run. */
const LOOK_MS = 500;
/** How long no worker may be there before a run counts as stopped. Longer than two looks. */
const QUIET_MS = 1_500;
const MAX_MS = 20_000;
/** How long the files of a run stay after the last thing that happened in it. */
export const KEPT_DAYS = 14;

/** Ends as soon as another process takes the run, so this one stops its worker at once. */
export function watchLease(lease: Lease, signal?: AbortSignal) {
  const lost = new AbortController();
  const look = () => {
    if (!lost.signal.aborted && !lease.isMine()) lost.abort(new StaleLease(lease.run));
  };
  const timer = setInterval(look, LOOK_MS);
  timer.unref();
  return {
    signal: signal ? AbortSignal.any([signal, lost.signal]) : lost.signal,
    /** Looks now. A worker that ends without a reason can be one that the other process killed. */
    look,
    end: () => clearInterval(timer),
  };
}

/** Kills all workers of a run, and waits until no new one comes. */
export async function stopWorkers(run: Run, id: number): Promise<void> {
  const from = Date.now();
  for (let quiet = from; Date.now() - quiet < QUIET_MS; ) {
    const alive = (await liveWorkers(run)).filter((name) => name.startsWith(`${id}-`));
    await Promise.all(alive.map((name) => stopWorker(run, name)));
    if (alive.length > 0) quiet = Date.now();
    if (Date.now() - from > MAX_MS) {
      throw new ExplainedError(
        `Some workers of run ${id} do not stop: ${alive.join(", ")}. See them with \`systemctl --user list-units 'forge-worker-*'\`.`,
      );
    }
    await wait(100);
  }
}

/**
 * Stops a run, whoever works on it. It takes the run first, so what the other process still says
 * does not count, and then stops the workers.
 */
export async function cancelRun(input: { run: Run; journal: Journal; id: number }) {
  const { run, journal, id } = input;
  const entry = journal.read(id);
  if (!entry) throw noRun(id);
  if (isOver(entry.execution)) return entry;
  const lease = journal.resume(id, { force: true });
  try {
    await stopWorkers(run, id);
    // The agent may have cost something that nobody wrote down.
    if (["implementing", "reviewing"].includes(stateOf(entry.execution))) lease.spend(undefined);
    lease.enter("cancelled", "You stopped the run.");
    return lease.entry();
  } finally {
    lease.release();
  }
}

/**
 * Takes back what a person allowed for a repo, and stops its work that waits or goes on. A patch that
 * is ready stays. The permission goes first, so nothing new starts in between.
 */
export async function revoke(input: {
  run: Run;
  journal: Journal;
  repos: Pick<RepoList, "setGrant">;
  repo: string;
}): Promise<number[]> {
  const { run, journal, repos, repo } = input;
  repos.setGrant(repo);
  const stopped: number[] = [];
  for (const { execution } of journal.runs()) {
    const isWork = ["queued", "implementing", "verifying", "reviewing"].includes(
      stateOf(execution),
    );
    if (!isWork || execution.repository.toLowerCase() !== repo.toLowerCase()) continue;
    await cancelRun({ run, journal, id: execution.run });
    stopped.push(execution.run);
  }
  return stopped;
}

/**
 * Looks at the runs whose process is gone, such as after WSL stopped. No model starts here: what
 * only costs time can go on, and what may have cost money waits for a person.
 */
export async function reconcile(input: { run: Run; journal: Journal }): Promise<Entry[]> {
  const { run, journal } = input;
  const changed: Entry[] = [];
  for (const entry of journal.runs()) {
    const { execution, request } = entry;
    const state = stateOf(execution);
    const isLeft =
      state === "implementing" ||
      state === "verifying" ||
      state === "reviewing" ||
      (state === "queued" && request.by === "command");
    if (!isLeft || journal.isAlive(entry)) continue;
    let lease: Lease;
    try {
      lease = journal.resume(execution.run);
    } catch (error) {
      // Another process looks at the same run at this moment.
      if (error instanceof ExplainedError) continue;
      throw error;
    }
    try {
      await stopWorkers(run, execution.run);
      if (state === "implementing") {
        lease.spend(undefined);
        lease.enter(
          "interrupted",
          `Forge stopped while the agent worked, so nobody knows what it cost. Start it again with \`forge local retry ${execution.run}\`, or end it with \`forge local cancel ${execution.run}\`.`,
        );
      } else if (state === "reviewing") {
        lease.spend(undefined);
        lease.enter(
          "verified",
          "Forge stopped during the review, so there is none, and nobody knows what it cost.",
        );
      } else if (state === "verifying") {
        lease.enter("candidate", "Forge stopped during the tests. They can run again.");
      } else {
        lease.enter("cancelled", "Forge stopped before the agent started.");
      }
      changed.push(lease.entry());
      // An interrupted run keeps its story, so nobody pays for a second one by mistake.
      if (state === "implementing") lease.handOver();
      else if (request.by === "service" && state === "verifying") lease.handOver();
      else lease.release();
    } catch (error) {
      if (!(error instanceof StaleLease)) throw error;
    }
  }
  return changed;
}

/**
 * Deletes the files of old runs. It touches only folders of runs in the journal, and never one that
 * a process works on. The record stays, because it is small and has the cost.
 */
export function cleanUp(input: { data: string; journal: Journal; now: number }): number[] {
  const { data, journal, now } = input;
  forgetSources({ data, journal, before: now - KEPT_DAYS * 86_400_000 });
  const folder = attemptsFolder(data);
  if (!existsSync(folder)) return [];
  const removed: number[] = [];
  for (const name of readdirSync(folder)) {
    const [, run, attempt] = /^([1-9]\d*)-([1-9]\d*)$/.exec(name)?.map(Number) ?? [];
    const entry = run && attempt ? journal.read(run) : undefined;
    if (!run || !attempt || !entry || entry.execution.attempt < attempt) continue;
    const last = entry.execution.events.at(-1)?.at;
    const isOld = last !== undefined && now - Date.parse(last) > KEPT_DAYS * 86_400_000;
    if (!isOld || (journal.isAlive(entry) && isBusy(entry))) continue;
    disposeWorkspace(data, { run, attempt });
    removed.push(run);
  }
  return removed;
}
export const isBusy = ({ execution }: Entry) =>
  ["queued", "implementing", "verifying", "reviewing", "publishing"].includes(stateOf(execution));

export const hasFiles = (data: string, { run, attempt }: Entry["execution"]) =>
  existsSync(join(attemptsFolder(data), `${run}-${attempt}`));
