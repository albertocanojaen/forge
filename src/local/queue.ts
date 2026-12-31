import { stateOf } from "../core/execution.js";
import type { Grant } from "../core/execution-policy.js";
import { capacityOf, inTurn, type Machine } from "../core/turns.js";
import type { Run } from "../daemon/run.js";
import { textOf } from "../daemon/watch.js";
import { type AdmissionGitHub, recheck } from "./admission.js";
import { type Entry, type Journal, type Lease, openJournal, StaleLease } from "./journal.js";
import { localKey } from "./local-agent.js";
import { type Places, thisMachine } from "./places.js";
import { type PreviewOptions, preview } from "./preview.js";
import { proveCandidate } from "./proof.js";
import { checkComputer, isFailed, requireAll, requireEnvironment } from "./readiness.js";
import { cleanUp, reconcile } from "./recovery.js";
import { asksReview, reviewCandidate } from "./review.js";
import { claimStory } from "./start.js";
import type { UnattendedHere } from "./unattended.js";
import { LIMITS } from "./verify.js";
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
  /** How many may run at once, when the computer has room for them. Without it, one. */
  workers?: () => number;
  /** The limits that a repo shares with CI. */
  places?: Places;
  /** The next story of a repo that may start without a question. */
  unattended?: Pick<UnattendedHere, "next" | "repos" | "stop">;
  /** Only for tests. */
  machine?: () => Machine;
  agent?: PreviewOptions["agent"];
};

/** In the record of a run until its agent starts, so that nothing starts after a person said no. */
const BY_ITSELF = "Forge starts this by itself.";

const isWorking = ({ execution }: Entry) =>
  ["implementing", "verifying", "reviewing"].includes(stateOf(execution));
const repoOf = ({ execution }: Entry) => execution.repository;
export type Queue = ReturnType<typeof createQueue>;
/** The local runs of the service, each one approved by a person before. */
export function createQueue(options: QueueOptions) {
  const { run, data, environment, grants, github, log, agent } = options;
  const { now = Date.now, workers = () => 1, places, unattended } = options;
  const { machine = thisMachine } = options;
  /** What this process works on, also before the record says it. */
  const active = new Map<number, Promise<void>>();
  const said = new Map<number, string>();
  const told = new Map<string, string>();
  /** The same reason is logged once. */
  const say = (id: number, text: string) => {
    if (said.get(id) !== text) log(`Local run ${id}: ${text}`);
    said.set(id, text);
  };

  /** Says why a story does not start yet, where the person looks. It stays in the queue. */
  function wait({ execution, reason }: Entry, why: string): void {
    const { run: id } = execution;
    say(id, `waits. ${why}`);
    if (reason === why) return;
    const lease = openJournal({ data, now }).resume(id);
    lease.note(why);
    lease.handOver();
  }

  function drop({ execution }: Entry, why = "It did not begin."): void {
    const lease = openJournal({ data, now }).resume(execution.run);
    lease.enter("cancelled", why);
    lease.release();
  }

  const tell = (repo: string, why: string) => {
    if (told.get(repo) !== why) log(`${repo}: nothing starts here by itself. ${why}`);
    told.set(repo, why);
  };
  /** Starts the next story that a person approved for it, or says why there is none. */
  async function startAlone(repo: string, begin: (entry: Entry) => void): Promise<void> {
    try {
      const { next, why, stopped } = (await unattended?.next(repo)) ?? {};
      if (stopped) unattended?.stop(repo);
      if (!next) return tell(repo, why ?? "No story is ready.");
      const missing = (await checkComputer({ run, data, environment, by: "service" })).find(
        isFailed,
      );
      if (missing) return tell(repo, `${missing.id}: ${missing.problem}`);
      const journal = openJournal({ data, now });
      const lease = await claimStory({ ...next, journal, by: "service" });
      lease.note(BY_ITSELF);
      lease.handOver();
      told.delete(repo);
      const entry = journal.read(lease.run);
      if (entry) begin(entry);
    } catch (error) {
      tell(repo, textOf(error));
    }
  }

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
    const isAlone = entry.reason === BY_ITSELF;
    // What can be solved without a new approval only makes the run wait.
    const missing = (await checkComputer({ run, data, environment, by: "service" })).find(isFailed);
    if (missing) {
      if (isAlone) return drop(entry, missing.problem);
      return wait(entry, `${missing.id}: ${missing.problem}`);
    }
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
      say(id, isAlone ? `started by itself for #${issue}` : "started");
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
    /** Starts the stories whose turn it is, and does not wait for their end. It never rejects. */
    async round(): Promise<void> {
      try {
        const journal = openJournal({ data, now });
        if (journal.paused()) return;
        await pickUp(journal);
        for (const entry of journal.runs()) {
          const { run: id } = entry.execution;
          if (entry.reason !== BY_ITSELF || stateOf(entry.execution) !== "queued") continue;
          if (active.has(id) || journal.isAlive(entry)) continue;
          // Only what may start now starts, and then as a new run.
          drop(entry, "The service stopped before this run began.");
        }
        const all = journal.runs();
        const isActive = (entry: Entry) =>
          active.has(entry.execution.run) || (isWorking(entry) && journal.isAlive(entry));
        const going = all.filter(isActive).map(repoOf);
        const waiting = all
          .filter(
            (entry) =>
              entry.request.by === "service" &&
              stateOf(entry.execution) === "queued" &&
              !active.has(entry.execution.run) &&
              !journal.isAlive(entry),
          )
          .map((entry) => ({ repo: repoOf(entry), run: entry.execution.run, entry }));
        const starts = all.flatMap(({ execution }) => {
          const { at } = execution.events.find(({ to }) => to === "implementing") ?? {};
          return at ? [{ repo: execution.repository, at: Date.parse(at) }] : [];
        });
        /** Why one more run does not fit. `true` when no other one fits either. */
        const obstacle = async (repo: string): Promise<string | true | undefined> => {
          const { freeMb, ...room } = machine();
          if (going.length >= Math.min(workers(), capacityOf(room, LIMITS))) return true;
          if (going.length > 0 && freeMb < LIMITS.memoryMb) {
            return `${freeMb} MB of memory are free, and one more run can need ${LIMITS.memoryMb} MB.`;
          }
          return places?.blocked(repo, going);
        };
        const begin = (entry: Entry) => {
          const { run: id, repository } = entry.execution;
          going.push(repository);
          const done = work(entry)
            .catch((error: unknown) => say(id, textOf(error)))
            .finally(() => active.delete(id));
          active.set(id, done);
        };
        for (const { repo, run: id, entry } of inTurn(waiting, starts)) {
          try {
            const why = await obstacle(repo);
            if (why === true) return;
            if (why) wait(entry, why);
            else begin(entry);
          } catch (error) {
            // Such as a person who cancels it at this moment.
            say(id, textOf(error));
          }
        }
        // What a person started goes first.
        const alone = (unattended?.repos() ?? []).map((repo) => ({ repo, run: 0 }));
        for (const { repo } of inTurn(alone, starts)) {
          const why = await obstacle(repo);
          if (why === true) return;
          if (why) tell(repo, why);
          else await startAlone(repo, begin);
        }
      } catch (error) {
        say(0, textOf(error));
      }
    },
    /** Waits for all that this process started. */
    async idle(): Promise<void> {
      await Promise.all(active.values());
    },
  };
}
