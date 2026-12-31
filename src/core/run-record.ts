import { z } from "zod";
import type { Runtime } from "./config.js";

const count = z.int().nonnegative();
const tokensSchema = z.strictObject({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
});
export type Tokens = z.infer<typeof tokensSchema>;

/** The name of a model. Without ">" it cannot end the hidden line that it is written in. */
const modelName = z.string().regex(/^[\w.:/@#[\]-]{1,100}$/);

/** Who did the work, in `run.json` and `review.json`. `null` always means that nobody knows. */
export const usedSchema = z.strictObject({
  runtime: z.enum(["claude-code", "copilot", "opencode", "codex"]),
  /** As `forge.yml` names it, so it can be "auto". */
  model: modelName.nullable(),
  /** `null` when `forge.yml` has none, so the agent used what it has for the model. */
  effort: z
    .string()
    .regex(/^[a-z]{1,20}$/)
    .nullable(),
  tokens: tokensSchema.nullable(),
});
export type Used = z.infer<typeof usedSchema>;

export const usedBy = (
  { runtime, model, ...agent }: { runtime: Runtime; model: string; effort?: string | undefined },
  tokens: Tokens | null,
): Used => ({
  ...{ runtime, model: modelName.safeParse(model).data ?? null },
  ...{ effort: agent.effort ?? null, tokens },
});

/** `null` when one part is not known, because a sum without it would look like the whole. */
export function addTokens(all: (Tokens | null)[]): Tokens | null {
  let sum: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const one of all) {
    if (!one) return null;
    sum = {
      input: sum.input + one.input,
      output: sum.output + one.output,
      cacheRead: sum.cacheRead + one.cacheRead,
      cacheWrite: sum.cacheWrite + one.cacheWrite,
    };
  }
  return all.length > 0 ? sum : null;
}

/** What the tests ran with. `null` always means that nobody knows. */
export const toolsSchema = z.strictObject({
  node: z
    .string()
    .regex(/^\d{1,4}(\.\d{1,6}){2}$/)
    .nullable(),
  /** Such as "pnpm@10.1.0". */
  manager: z
    .string()
    .regex(/^(npm|pnpm|yarn|bun)@\d[\w.-]{0,60}$/)
    .nullable(),
  /** Of the whole environment. Only a run on a computer of a person has one. */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
export type Tools = z.infer<typeof toolsSchema>;

/** "empty": nothing in the repo fits the story. "failed": the run went on without it. */
export const briefState = z.enum(["used", "empty", "failed"]);

/** Names of files in `.forge/harness.lock`. */
export const leftOut = z.array(z.string().regex(/^[\w.-]{1,100}$/)).max(50);

export const recordSchema = z
  .strictObject({
    run: z.int().positive(),
    attempt: z.int().positive(),
    round: z.int().min(1).max(3),
    job: z.enum(["implement", "review"]),
    used: usedSchema.nullable(),
    /** How it ended. A review is "ok" when it gave verdicts. "asked" is no try to build the story. */
    status: z.enum(["ok", "no_changes", "limit_reached", "failed", "asked"]).nullable(),
    /** `null` when nobody knows. A record of CI says 0 then, with `whole` as `false`. */
    usd: z.number().nonnegative().max(1_000_000).nullable(),
    /** `false` when it cost more than `usd`, or nobody knows. */
    whole: z.boolean(),
    ms: count.nullable(),
    /** Criteria that the tests of this round proved, and all of the story. Not for a review. */
    proven: count.nullable(),
    criteria: count.nullable(),
    /** Who chose the setup. Missing when it was the one of `forge.yml`, and for a review. */
    by: z.enum(["forgedev", "person", "trial", "automatic"]).optional(),
    /** Missing when nobody wrote them down, and for a review. */
    tools: toolsSchema.optional(),
    /** How many times the model answered. Only OpenCode says it. */
    steps: count.optional(),
    /** If the agent got a list of files. Missing when `forge.yml` does not ask for one. */
    brief: briefState.optional(),
    /** Rules of the harness that were too long for this run. */
    left_out: leftOut.optional(),
  })
  .refine(({ usd, whole }) => usd !== null || !whole);
/** One run of an agent for a story. It has no text of the story or of the agent. */
export type RunRecord = z.infer<typeof recordSchema>;

/** One entry for each run of an agent, the oldest first. The last one of the same run counts. */
export function mergeRecords(records: RunRecord[]): RunRecord[] {
  const byRun = new Map(
    records.map((one) => [`${one.run}/${one.attempt}/${one.round}/${one.job}`, one]),
  );
  return [...byRun.values()].sort(
    (a, b) =>
      a.run - b.run || a.attempt - b.attempt || a.round - b.round || a.job.localeCompare(b.job),
  );
}

export const MAX_RECORDS = 60;

/** A line that people do not see. It is right before the line with the costs. */
export const writeRecords = (records: RunRecord[], max = MAX_RECORDS) =>
  `<!-- forge:runs ${JSON.stringify(mergeRecords(records).slice(-max))} -->`;

/** Only right before the costs at the end, because the text before that can hold words of an agent. */
export function readRecords(body: string): RunRecord[] {
  const [, list = ""] =
    /(?:^|\n)<!-- forge:runs (\[.*\]) -->\s*<!-- forge:costs \[.*\] -->\s*(?:<!-- forge:proof -->\s*)?$/.exec(
      body,
    ) ?? [];
  try {
    return z.array(recordSchema).max(MAX_RECORDS).parse(JSON.parse(list));
  } catch {
    return [];
  }
}
