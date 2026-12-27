import { z } from "zod";

const count = z.int().nonnegative();
/** What an answer of a model took, by the names on the page. */
export type Tokens = { input: number; cacheWrite: number; cacheRead: number; output: number };
/** One answer of a model. Nothing else of a log is kept. */
export type Call = { at: number; model: string; tokens: Tokens };

/** Of a line that Claude Code writes for an answer. The texts in it are not even named here. */
const answerSchema = z.object({
  timestamp: z.iso.datetime(),
  cwd: z.string().min(1),
  message: z.object({
    id: z.string().min(1),
    // Only what looks like a name, because it goes to the page.
    model: z.string().regex(/^[\w.:@/[\]-]{1,100}$/),
    usage: z.object({
      input_tokens: count,
      cache_creation_input_tokens: count,
      cache_read_input_tokens: count,
      output_tokens: count,
    }),
  }),
});
const lineSchema = z.object({ type: z.string() });
/** Claude Code itself wrote this answer, for example about an error. No model worked. */
const OWN_ANSWER = '"model":"<synthetic>"';

/** `id` is the same on each line of one answer. `folder` says which repo it was for. */
export type LoggedCall = { id: string; folder: string; call: Call };

/** `undefined` for a line without an answer, and "unknown" for one that Forge cannot read. */
export function readLine(line: string): LoggedCall | "unknown" | undefined {
  if (line.trim() === "") return undefined;
  // Most lines are long and have no answer, so they are not parsed.
  if (!line.includes('"assistant"')) return /^\{.*\}\s*$/s.test(line) ? undefined : "unknown";
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "unknown";
  }
  const kind = lineSchema.safeParse(value);
  if (!kind.success) return "unknown";
  if (kind.data.type !== "assistant") return undefined;
  const answer = answerSchema.safeParse(value);
  if (!answer.success) return line.includes(OWN_ANSWER) ? undefined : "unknown";
  const { timestamp, cwd, message } = answer.data;
  const { usage } = message;
  const tokens = {
    input: usage.input_tokens,
    cacheWrite: usage.cache_creation_input_tokens,
    cacheRead: usage.cache_read_input_tokens,
    output: usage.output_tokens,
  };
  return {
    id: message.id,
    folder: cwd,
    call: { at: Date.parse(timestamp), model: message.model, tokens },
  };
}

export type SessionGroup = { name: string; calls: number; tokens: Tokens };
export type SessionNumbers = {
  calls: number;
  tokens: Tokens;
  /** How much a model had to read for an answer, in tokens. Half of the answers had more. */
  context: number | null;
  /** The model with the most tokens first. */
  models: SessionGroup[];
  /** By their Monday, such as "2026-12-21", the newest first. In UTC. */
  weeks: SessionGroup[];
};

export function countCalls(calls: Call[]): SessionNumbers {
  const sum = (some: Call[]) =>
    some.reduce<Tokens>(
      (all, { tokens }) => ({
        input: all.input + tokens.input,
        cacheWrite: all.cacheWrite + tokens.cacheWrite,
        cacheRead: all.cacheRead + tokens.cacheRead,
        output: all.output + tokens.output,
      }),
      { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
    );
  const groupBy = (nameOf: (call: Call) => string): SessionGroup[] =>
    [...Map.groupBy(calls, nameOf)].map(([name, some]) => ({
      ...{ name, calls: some.length },
      tokens: sum(some),
    }));
  return {
    calls: calls.length,
    tokens: sum(calls),
    context: median(calls.map(({ tokens }) => totalOf(tokens) - tokens.output)),
    models: groupBy(({ model }) => model).sort((a, b) => totalOf(b.tokens) - totalOf(a.tokens)),
    weeks: groupBy(({ at }) => mondayOf(at)).sort((a, b) => (a.name < b.name ? 1 : -1)),
  };
}

export const totalOf = ({ input, cacheWrite, cacheRead, output }: Tokens) =>
  input + cacheWrite + cacheRead + output;

function median(numbers: number[]): number | null {
  const sorted = numbers.toSorted((a, b) => a - b);
  const [low, high] = [sorted[(sorted.length - 1) >> 1], sorted[sorted.length >> 1]];
  return low === undefined || high === undefined ? null : Math.round((low + high) / 2);
}

function mondayOf(at: number): string {
  const day = new Date(at);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}
