import { stateOf } from "../core/execution.js";
import type { Grant } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import type { Run } from "../daemon/run.js";
import { textOf } from "../daemon/watch.js";
import { type AdmissionGitHub, recheck } from "./admission.js";
import { type Entry, type Journal, type Lease, openJournal, StaleLease } from "./journal.js";
import { localKey } from "./local-agent.js";
import { type PreviewOptions, preview } from "./preview.js";
import { proveCandidate } from "./proof.js";
import { checkComputer, isFailed, requireAll, requireEnvironment } from "./readiness.js";
import { cleanUp, reconcile } from "./recovery.js";
import { asksReview, reviewCandidate } from "./review.js";
import { workspaceOf } from "./workspace.js";

export type QueueOptions = {
  run: Run;
  data: string;
  environment: NodeJS.ProcessEnv;
  /** Read again for each story, so a change of the person counts at once. */
  grants: () => Grant[];
  github: (repo: string) => Promise<AdmissionGitHub>;
  log: (line: string) => void;
  now?: () => number;
  /** Only for tests. */
  agent?: PreviewOptions["agent"];
};

const isWorking = ({ execution }: Entry) =>
  ["implementing", "verifying", "reviewing"].includes(stateOf(execution));

/** The local runs of the service: one after the other, each one approved by a person before. */
export function createQueue(options: QueueOptions) {
  const { run, data, environment, grants, github, log, agent } = options;
  const { now = Date.now } = options;
  const said = new Map<number, string>();
  /** The same reason is logged once. */
  const say = (id: number, text: string) => {
    if (said.get(id) !== text) log(`Local run ${id}: ${text}`);
    said.set(id, text);
  };

  /** The tests cost nothing, so they need no new question. */
  async function prove(lease: Lease) {
    const { proof } = await proveCandidate({
      ...{ run, environment, data, lease, now },
      workspace: workspaceOf(data, lease.get()),
      log: () => {},
    });
    const proven = proof.criteria.filter(({ status }) => status === "proven").length;
    say(lease.run, `the tests ran, and ${proven} of ${proof.criteria.length} criteria are proven`);
  }

  async function work(entry: Entry) {
    const { execution, request } = entry;
    const { run: id, repository, issue, baseSha } = execution;
    const { clone, baseBranch, textDigest } = request;
    // What can be solved without a new approval only makes the run wait.
    const missing = (await checkComputer({ run, data, environment, by: "service" })).find(isFailed);
    if (missing) return say(id, `waits. ${missing.id}: ${missing.problem}`);
    const admission = await recheck(
      { repo: repository, baseBranch, textDigest, workItem: { issue, baseSha } },
      { github: await github(repository), grants: grants() },
    );
    const lease = openJournal({ data, now }).resume(id);
    try {
      if (!admission.allowed) {
        lease.enter("cancelled", admission.reason);
        return say(id, `did not start. ${admission.reason}`);
      }
      requireEnvironment(data, clone, baseSha);
      say(id, "started");
      const done = await preview({
        ...{ run, environment, data, source: clone, story: admission.story, lease, now },
        ...{ modelKey: localKey(environment, "service"), ...(agent && { agent }) },
      });
      if (!done.ok) return say(id, `made no patch. ${done.reason}`);
      await prove(lease);
      const workspace = workspaceOf(data, lease.get());
      if (!asksReview(workspace, lease.get())) return;
      // The limit that the person said yes to has room for it.
      const review = await reviewCandidate({
        ...{ run, environment, data, workspace, lease, now, ...(agent && { agent }) },
        modelKey: localKey(environment, "service"),
      });
      say(id, "problem" in review.result ? "there is no review" : "the review is done");
    } catch (error) {
      if (stateOf(lease.get()) === "queued" && !(error instanceof StaleLease)) {
        lease.enter("cancelled", textOf(error));
      }
      throw error;
    } finally {
      lease.release();
    }
  }

  /** Looks for work whose process is gone. The tests go on, and no model starts again. */
  async function pickUp(journal: Journal): Promise<void> {
    for (const { execution, reason = "" } of await reconcile({ run, journal })) {
      say(execution.run, reason);
    }
    for (const { execution, request } of journal.runs()) {
      if (request.by !== "service" || stateOf(execution) !== "candidate") continue;
      if (journal.read(execution.run)?.reason?.startsWith("Forge stopped during") !== true) {
        continue;
      }
      const lease = journal.resume(execution.run);
      try {
        const checks = await checkComputer({ run, data, environment, by: "service" });
        requireAll(checks.filter(({ id }) => id !== "key"));
        await prove(lease);
      } catch (error) {
        say(execution.run, textOf(error));
      } finally {
        lease.release();
      }
    }
  }

  return {
    /** Once, when the service starts. It starts no agent. */
    async begin(): Promise<void> {
      const journal = openJournal({ data, now });
      const paused = journal.paused();
      if (paused) return log(paused);
      await pickUp(journal);
      for (const file of journal.quarantined) log(`A damaged record is in ${file}`);
      const removed = cleanUp({ data, journal, now: now() });
      if (removed.length > 0) log(`Deleted the files of old local runs: ${removed.join(", ")}`);
    },
    /** Takes the oldest story that waits, when nothing else works here. It never rejects. */
    async round(): Promise<void> {
      let id = 0;
      try {
        const journal = openJournal({ data, now });
        if (journal.paused()) return;
        await pickUp(journal);
        const all = journal.runs();
        if (all.some((entry) => isWorking(entry) && journal.isAlive(entry))) return;
        const next = all.findLast(
          ({ execution, request }) => request.by === "service" && stateOf(execution) === "queued",
        );
        if (!next || journal.isAlive(next)) return;
        id = next.execution.run;
        await work(next);
      } catch (error) {
        say(id, error instanceof ExplainedError ? error.message : textOf(error));
      }
    },
  };
}
