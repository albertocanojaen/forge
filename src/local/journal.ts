import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  advance,
  type Execution,
  type ExecutionState,
  executionSchema,
  isOver,
  newExecution,
  parseExecution,
  stateOf,
} from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { mergeRecords, type RunRecord, recordSchema } from "../core/run-record.js";
import type { WorkItem } from "../core/work-item.js";

const ownerSchema = z.strictObject({ boot: z.string(), pid: z.int(), started: z.string() });
/** A process of this computer. After a restart, another one can have its number. */
export type Owner = z.infer<typeof ownerSchema>;

const { repository, issue, run: runId } = executionSchema.shape;
/** Who works on a story. The one with the highest number counts, and all others are too late. */
const claimSchema = z.strictObject({
  ...{ version: z.literal(1), repository, issue, run: runId },
  released: z.boolean(),
});
type Claim = z.infer<typeof claimSchema>;

const entrySchema = z.strictObject({
  version: z.literal(1),
  execution: z.unknown().transform(parseExecution),
  owner: ownerSchema,
  /** Where the person was, and what they saw when they said yes. No text of the story. */
  request: z.strictObject({
    clone: z.string(),
    baseBranch: z.string(),
    textDigest: z.string(),
    /** What the work branch had at the start. `null` when it did not exist. */
    head: z.string().nullable(),
    /** Who starts it: the command that the person gave, or the service. */
    by: z.enum(["command", "service"]),
  }),
  budget: z.strictObject({
    limit: z.number().positive(),
    spent: z.number().nonnegative(),
    /** False when a model may have worked and nobody knows the cost. */
    whole: z.boolean(),
  }),
  /** What Forge sent to GitHub, written down before the answer, which can get lost. */
  publication: z
    .strictObject({
      commit: z.string(),
      pull: z.int().positive().optional(),
      /** The run in CI that tests this commit. */
      verification: z.strictObject({ run: z.int().positive(), url: z.url() }).optional(),
    })
    .optional(),
  /** What each agent did, in the format of CI. It stays when the files of the run are deleted. */
  records: z.array(recordSchema).max(100).optional(),
  /** Why it ended, in words of Forge. */
  reason: z.string().optional(),
});
export type Entry = z.infer<typeof entrySchema>;

/** Dollars that this run can still spend, or `undefined` when nobody knows it. */
export const remainingOf = ({ budget: { limit, spent, whole } }: Pick<Entry, "budget">) =>
  whole ? Math.max(0, limit - spent) : undefined;

/** The words for records in a format that comes after this one. */
const NEWER =
  "A newer version of Forge wrote records of local runs here, and this one cannot read them. Nothing starts or goes on here, and the records stay as they are. Run `forge update`.";
const versionOf = z.object({ version: z.number() });
function isOfNewer(value: unknown): boolean {
  const inside = z.object({ execution: versionOf }).safeParse(value).data?.execution;
  return [versionOf.safeParse(value).data, inside].some((one) => one && one.version > 1);
}

/** If something can still happen in this run. */
export const unfinished = ({ execution }: Pick<Entry, "execution">) => !isOver(execution);

export class StaleLease extends ExplainedError {
  constructor(run: number) {
    super(
      `Another process took over run ${run}, so this result came too late and does not count. See the run with \`forge local show ${run}\`.`,
    );
  }
}

/** The part of the journal that one process may write. */
export type Lease = {
  run: number;
  entry(): Entry;
  /** The same as `entry().execution`. */
  get(): Execution;
  enter(to: ExecutionState, reason?: string): Execution;
  /** False when another process took over. */
  isMine(): boolean;
  /** Starts the run from its beginning, with the money of before still spent. Only for a person. */
  again(change?: Partial<Pick<Entry["request"], "by" | "clone">>): Execution;
  /** Leaves the run to the next process that takes it. The story stays reserved. */
  handOver(): void;
  /** Writes down why a run waits, without another state. */
  note(reason: string): void;
  publish(publication: NonNullable<Entry["publication"]>): void;
  /** `undefined` when a model worked and nobody knows the cost. */
  spend(usd: number | undefined): void;
  /** The last one about the same work counts. */
  record(one: RunRecord): void;
  /** Lets others work on the story, or on this run. */
  release(): void;
};
export type Claimed = { acquired: true; lease: Lease } | { acquired: false; run: number };
export type Journal = ReturnType<typeof openJournal>;

const NOBODY: Owner = { boot: "", pid: 0, started: "" };
const thisProcess = (): Owner => ({
  boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
  pid: process.pid,
  started: startOf(process.pid) ?? "",
});
function startOf(pid: number): string | undefined {
  try {
    // The name of the program can have spaces and brackets, so count from its end.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}
export const isRunning = ({ boot, pid, started }: Owner): boolean =>
  boot === thisProcess().boot && startOf(pid) === started;

/** Writes a file so that it is on the disk in full, or not at all, also when the power goes off. */
export function writeSafely(file: string, value: unknown, { exclusive = false } = {}): void {
  const temp = `${file}.${randomUUID()}.new`;
  const handle = openSync(temp, "wx", 0o600);
  try {
    writeSync(handle, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  try {
    // A link fails when the name exists, and a rename does not.
    if (exclusive) linkSync(temp, file);
    else renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  const folder = openSync(dirname(file), "r");
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

export const noRun = (run: number) =>
  new ExplainedError(
    `There is no run ${run} on this computer, or its record is damaged. See the runs with \`forge local list\`.`,
  );

const isThere = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "EEXIST";
const numbersIn = (folder: string): number[] => {
  try {
    return readdirSync(folder)
      .flatMap((name) => /^([1-9]\d*)\.json$/.exec(name)?.[1] ?? [])
      .map(Number)
      .sort((a, b) => b - a);
  } catch {
    return [];
  }
};

/**
 * What this computer knows of its local runs. Several processes can use it at the same time: each
 * takeover of a story has a higher number and files of its own, so what an old process still writes
 * is never read.
 */
export function openJournal(input: {
  data: string;
  now?: () => number;
  /** Only for tests. */
  owner?: Owner;
  isAlive?: (owner: Owner) => boolean;
}) {
  const { data, now = Date.now, owner = thisProcess() } = input;
  const isAlive = (one: Owner) => one.pid !== NOBODY.pid && (input.isAlive ?? isRunning)(one);
  const root = join(data, "journal");
  const [stories, runs, damaged] = ["stories", "runs", "quarantine"].map((name) =>
    join(root, name),
  ) as [string, string, string];
  for (const folder of [stories, runs, damaged]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  const storyFolder = (one: Pick<Claim, "repository" | "issue">) => {
    const name = `${one.repository.toLowerCase()}#${one.issue}`;
    return join(stories, createHash("sha256").update(name).digest("hex"));
  };
  const runFolder = (run: number) => join(runs, String(run));
  const quarantined: string[] = [];
  /** The files that a newer Forge wrote. This one cannot read them, and leaves them as they are. */
  const newer = new Set<string>();

  /** The newest file of a folder. A damaged one goes away, and never counts as something else. */
  function newest<T>(folder: string, schema: z.ZodType<T>): { number: number; value?: T } {
    const number = numbersIn(folder)[0] ?? 0;
    if (number === 0) return { number };
    const file = join(folder, `${number}.json`);
    let found: unknown;
    try {
      found = JSON.parse(readFileSync(file, "utf8"));
      return { number, value: schema.parse(found) };
    } catch {
      if (isOfNewer(found)) {
        newer.add(file);
        return { number };
      }
      const kept = join(damaged, `${now()}-${randomUUID()}.json`);
      try {
        renameSync(file, kept);
        quarantined.push(kept);
      } catch {
        // Another process did the same at this moment.
      }
      return { number };
    }
  }
  const claimOf = (one: Pick<Claim, "repository" | "issue">) => {
    const folder = storyFolder(one);
    const { number, value } = newest(folder, claimSchema);
    if (newer.size > 0) throw new ExplainedError(NEWER);
    if (number > 0 && !value) {
      // The number is used up, because an old process can still have it.
      tryWrite(folder, number + 1, { version: 1, ...pick(one), run: 1, released: true });
      return { number: number + 1 };
    }
    return { number, claim: value };
  };
  const pick = ({ repository, issue }: Pick<Claim, "repository" | "issue">) => ({
    repository,
    issue,
  });
  /** False when another process was faster. */
  function tryWrite(folder: string, number: number, claim: Claim): boolean {
    mkdirSync(folder, { recursive: true });
    try {
      writeSafely(join(folder, `${number}.json`), claim, { exclusive: true });
      return true;
    } catch (error) {
      if (isThere(error)) return false;
      throw error;
    }
  }
  const read = (run: number): Entry | undefined => newest(runFolder(run), entrySchema).value;

  function leaseOf(claim: Claim, number: number, start: Entry): Lease {
    const folder = storyFolder(claim);
    const file = join(runFolder(claim.run), `${number}.json`);
    let entry = start;
    const isMine = () => numbersIn(folder)[0] === number;
    const write = (next: Entry) => {
      if (!isMine()) throw new StaleLease(claim.run);
      writeSafely(file, next);
      entry = next;
    };
    return {
      run: claim.run,
      entry: () => entry,
      get: () => entry.execution,
      isMine,
      again(change) {
        const { reason: _old, ...rest } = entry;
        const request = { ...rest.request, ...change };
        const { attempt } = entry.execution;
        const execution = { ...entry.execution, attempt: attempt + 1, round: 1, events: [] };
        write({ ...rest, request, execution });
        return execution;
      },
      note: (reason) => write({ ...entry, reason }),
      publish: (publication) => write({ ...entry, publication }),
      handOver: () => write({ ...entry, owner: NOBODY }),
      enter(to, reason) {
        const { execution } = entry;
        const id = `${execution.attempt}.${execution.events.length}.${to}`;
        const at = new Date(now()).toISOString();
        const { reason: _old, ...rest } = entry;
        write({
          ...rest,
          execution: advance(execution, { id, to, at }),
          ...(reason && { reason }),
        });
        return entry.execution;
      },
      spend(usd) {
        const { limit, spent, whole } = entry.budget;
        const budget = { limit, spent: spent + (usd ?? 0), whole: whole && usd !== undefined };
        write({ ...entry, budget });
      },
      record: (one) =>
        write({ ...entry, records: mergeRecords([...(entry.records ?? []), one]).slice(-100) }),
      release() {
        if (isMine()) tryWrite(folder, number + 1, { ...claim, released: true });
      },
    };
  }

  /** Takes a story for a run that has its files already. */
  function take(claim: Claim, before: number, entry: Entry): Lease | undefined {
    const number = before + 1;
    mkdirSync(runFolder(claim.run), { recursive: true });
    // First the run, so that nobody ever finds a claim without one.
    const file = join(runFolder(claim.run), `${number}.json`);
    try {
      writeSafely(file, entry, { exclusive: true });
    } catch (error) {
      if (isThere(error)) return undefined;
      throw error;
    }
    if (tryWrite(storyFolder(claim), number, claim)) {
      const folder = storyFolder(claim);
      for (const old of numbersIn(folder).slice(5)) rmSync(join(folder, `${old}.json`));
      return leaseOf(claim, number, entry);
    }
    return undefined;
  }

  /** A number that no other run has. */
  function newRun(): number {
    for (let run = now(); ; run++) {
      try {
        mkdirSync(runFolder(run));
        return run;
      } catch (error) {
        if (!isThere(error)) throw error;
      }
    }
  }

  const all = (): Entry[] =>
    readdirSync(runs)
      .map(Number)
      .filter((run) => Number.isSafeInteger(run) && run > 0)
      .sort((a, b) => b - a)
      .flatMap((run) => read(run) ?? []);
  /** Why nothing may start or go on here, when a newer Forge worked here before. */
  function paused(): string | undefined {
    all();
    return newer.size > 0 ? NEWER : undefined;
  }
  function requireKnown(): void {
    const why = paused();
    if (why) throw new ExplainedError(why);
  }

  return {
    quarantined,
    read,
    paused,
    /** All runs, the newest first. */
    runs: all,
    isAlive: (entry: Entry) => isAlive(entry.owner),
    /** Starts a run of a story, or gives the number of the one that has the story already. */
    claim(story: {
      repository: string;
      runtime: Execution["runtime"];
      workItem: WorkItem;
      request: Entry["request"];
      limit: number;
    }): Claimed {
      requireKnown();
      const { repository, runtime, workItem, request, limit } = story;
      const key = { repository, issue: workItem.issue };
      for (;;) {
        const { number, claim } = claimOf(key);
        if (claim && !claim.released) {
          const entry = read(claim.run);
          if (entry && !isOver(entry.execution)) return { acquired: false, run: claim.run };
          // Its record is damaged, or it stopped between its end and the release.
        }
        const run = newRun();
        const lease = take({ version: 1, ...key, run, released: false }, number, {
          ...{ version: 1, owner, request, budget: { limit, spent: 0, whole: true } },
          execution: newExecution({ repository, mode: "local", runtime, run, workItem }),
        });
        if (lease) return { acquired: true, lease };
        rmSync(runFolder(run), { recursive: true, force: true });
      }
    },
    /**
     * Goes on with a run that nobody works on. Everything that it did before still counts. With
     * `force` it takes the run from a process that is alive, whose results are then too late.
     */
    resume(run: number, { force = false } = {}): Lease {
      requireKnown();
      const entry = read(run);
      if (!entry) throw noRun(run);
      const { repository, issue } = entry.execution;
      const { number, claim } = claimOf({ repository, issue });
      if (claim && !claim.released) {
        const other = claim.run === run ? entry : read(claim.run);
        const isFree =
          claim.run === run ? force || !isAlive(entry.owner) : !other || isOver(other.execution);
        if (!isFree) {
          throw new ExplainedError(
            `Run ${claim.run} works on ${repository}#${issue} now. Wait for it, or stop it with \`forge local cancel ${claim.run}\`.`,
          );
        }
      }
      // The claims of a story and the files of its run count together, and never go down.
      const before = Math.max(number, numbersIn(runFolder(run))[0] ?? 0);
      const lease = take({ version: 1, repository, issue, run, released: false }, before, {
        ...{ ...entry, owner },
      });
      if (!lease) throw new ExplainedError(`Another process took run ${run} at this moment.`);
      return lease;
    },
    state: (run: number) => {
      const entry = read(run);
      return entry && stateOf(entry.execution);
    },
  };
}
