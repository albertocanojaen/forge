import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentRun } from "./agent-run.js";
import { RUNTIMES } from "./config.js";
import { ExplainedError } from "./failure.js";
import type { RunRecord } from "./run-record.js";
import { type WorkItem, workItemSchema } from "./work-item.js";

/** Where the work of a run happens. */
export const MODES = ["ci", "local"] as const;
export type Mode = (typeof MODES)[number];

/** What can come after each state. Nothing comes after the last three. */
const NEXT = {
  queued: ["implementing", "failed", "cancelled"],
  implementing: ["candidate", "interrupted", "failed", "cancelled"],
  /** Forge stopped while the agent worked. Nobody knows the cost, so only a person can go on. */
  interrupted: ["failed", "cancelled"],
  /** There is a patch that Forge checked, and no test ran on it. */
  candidate: ["verifying", "failed", "cancelled"],
  /** Back to the patch when no test could run, because the tests cost nothing and can run again. */
  verifying: ["verified", "candidate", "failed", "cancelled"],
  /** The tests ran. The proof says what they proved. */
  verified: ["reviewing", "implementing", "publishing", "failed", "cancelled"],
  /** A second agent judges the patch. It costs money, and it changes nothing. */
  reviewing: ["verified", "failed", "cancelled"],
  publishing: ["published", "failed", "cancelled"],
  published: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<string, readonly string[]>;
export type ExecutionState = keyof typeof NEXT;
const STATES = Object.keys(NEXT) as [ExecutionState, ...ExecutionState[]];

export const MAX_ROUNDS = 3;
const eventSchema = z.strictObject({
  /** The same event can arrive twice. It has the same id then. */
  id: z.string().regex(/^[\w.:-]{1,100}$/),
  to: z.enum(STATES),
  at: z.iso.datetime(),
});
export type ExecutionEvent = z.infer<typeof eventSchema>;

export const executionSchema = z.strictObject({
  version: z.literal(1),
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  issue: workItemSchema.shape.issue,
  /** Of the text of the story that a person approved. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  baseSha: workItemSchema.shape.baseSha,
  mode: z.enum(MODES),
  runtime: z.enum(RUNTIMES),
  /** A number of GitHub, or of this computer for a local run. */
  run: z.int().positive(),
  attempt: z.int().positive(),
  round: z.int().min(1).max(MAX_ROUNDS),
  /** All that happened, the oldest first. The last one says the state. */
  events: z.array(eventSchema).max(50),
});
/** One attempt to build a story from one commit. It has no text of the story or of the agent. */
export type Execution = z.infer<typeof executionSchema>;

export class ExecutionError extends ExplainedError {
  override name = "ExecutionError";
}

export const stateOf = ({ events }: Pick<Execution, "events">): ExecutionState =>
  events.at(-1)?.to ?? "queued";

export const isOver = (execution: Pick<Execution, "events">): boolean =>
  NEXT[stateOf(execution)].length === 0;

/** Of everything in the story that the agent gets. Another text is another digest. */
export function storyDigest(workItem: WorkItem): string {
  const { title, story, criteria, readFirst, outOfScope } = workItem;
  const parts = [title, story, criteria.map(({ id, text }) => [id, text]), readFirst, outOfScope];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function newExecution(
  input: Pick<Execution, "repository" | "mode" | "runtime" | "run"> & {
    workItem: WorkItem;
    attempt?: number;
  },
): Execution {
  const { workItem, attempt = 1, ...rest } = input;
  const { issue, baseSha } = workItem;
  return executionSchema.parse({
    ...rest,
    ...{ version: 1, issue, digest: storyDigest(workItem), baseSha, attempt, round: 1, events: [] },
  });
}

/** Gives the record after an event. An event that it has already changes nothing. */
export function advance(execution: Execution, event: ExecutionEvent): Execution {
  const known = execution.events.find(({ id }) => id === event.id);
  if (known) {
    if (known.to === event.to) return execution;
    throw new ExecutionError(
      `The event "${event.id}" of run ${execution.run} says "${event.to}", and it said "${known.to}" before. Start the story again.`,
    );
  }
  const from = stateOf(execution);
  if (!(NEXT[from] as readonly string[]).includes(event.to)) {
    throw new ExecutionError(
      `Run ${execution.run} is "${from}", so it cannot become "${event.to}". Start the story again.`,
    );
  }
  const round = from === "verified" && event.to === "implementing" ? 1 : 0;
  if (execution.round + round > MAX_ROUNDS) {
    throw new ExecutionError(
      `Run ${execution.run} had its ${MAX_ROUNDS} rounds. Look at what is still open, and start the story again.`,
    );
  }
  return {
    ...execution,
    round: execution.round + round,
    events: [...execution.events, eventSchema.parse(event)],
  };
}

/** Reads a record that somebody else may have changed. Its events must be possible, one by one. */
export function parseExecution(value: unknown): Execution {
  const version = z.object({ version: z.unknown() }).safeParse(value).data?.version;
  if (typeof version === "number" && version !== 1) {
    throw new ExecutionError(
      `Another version of Forge wrote the record of this run (format ${version}, and this one reads 1). Update Forge, or start the story again.`,
    );
  }
  const parsed = executionSchema.safeParse(value);
  if (!parsed.success) {
    const names = parsed.error.issues.map(({ path }) => path.join(".") || "(all)").join(", ");
    throw new ExecutionError(
      `The record of this run is damaged: ${names}. Start the story again; its files are not used.`,
    );
  }
  const { events, round, ...rest } = parsed.data;
  const replayed = events.reduce(advance, { ...rest, round: 1, events: [] } as Execution);
  if (replayed.round !== round || replayed.events.length !== events.length) {
    throw new ExecutionError(
      `The record of run ${rest.run} does not fit its events. Start the story again; its files are not used.`,
    );
  }
  return replayed;
}

/**
 * What the agent did in this round, as CI writes it in the proof. `work` is `undefined` when nobody
 * knows how it ended, and `proven` is `null` when no test ran.
 */
export function recordOf(
  { run, attempt, round }: Pick<Execution, "run" | "attempt" | "round">,
  work: AgentRun | undefined,
  { proven, criteria }: { proven: number | null; criteria: number },
): RunRecord {
  const usd = work?.costUsd ?? null;
  return {
    ...{ run, attempt, round, job: "implement" },
    used: work?.used ?? null,
    status: work?.status ?? null,
    ...{ usd, whole: usd !== null && !work?.costIncomplete },
    ms: work?.durationMs ?? null,
    ...(work?.steps !== undefined && { steps: work.steps }),
    ...(work?.brief && { brief: work.brief }),
    ...(work?.left_out && { left_out: work.left_out }),
    ...{ proven, criteria },
  };
}
