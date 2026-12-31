import { z } from "zod";
import { costText, type RunCost, writeCosts } from "./cost.js";
import { READY_LABEL } from "./gate.js";
import { type RunRecord, writeRecords } from "./run-record.js";
import { MAX_TEST_MESSAGE } from "./test-report.js";

export const BLOCKED_LABEL = "forge:blocked";

/** Where `gate` and `publish` leave the reason for the `report` job. */
export const FAILURE_FILE = "failure.json";
export const failureSchema = z.strictObject({ reason: z.string() });

/**
 * Text that the runner of GitHub Actions does not read as a command. It looks for "::" at the start
 * of a line and for "##[" anywhere, and a lone "\r" also ends a line.
 */
export const withoutCommands = (text: string): string =>
  text.replace(/(^|[\r\n])([^\S\r\n]*):(?=:)/g, "$1$2: ").replaceAll("##[", "# #[");

/** An error whose message is written for people, without values that Forge did not choose. */
export class ExplainedError extends Error {}

/** The first line of a comment with questions of the agent. */
export const ASKS = "**The agent has questions before it writes code.**";

/** What people see on the issue. `reason` is `undefined` when the job could not say why. */
export function failureComment(input: {
  job: string;
  cancelled: boolean;
  reason: string | undefined;
  runUrl: string;
  cost?: RunCost | undefined;
  /** What each agent of this run did. Only together with `cost`. */
  records?: RunRecord[];
  /** `reason` has the questions of the agent about the story. */
  asked?: boolean;
}): string {
  const { job, cancelled, runUrl, cost, records = [], asked = false } = input;
  const again = `remove the label \`${READY_LABEL}\` from this issue and add it again`;
  const reason = cancelled ? undefined : input.reason;
  const why = cancelled
    ? "The run was cancelled, or the job reached its time limit."
    : "The job stopped before it could say why, for example by an error or its time limit.";
  const next = asked
    ? `Correct these criteria on the page of the story in \`forge ui\`, which starts a new run. Or edit the text of this issue, and then ${again}. A run does not read comments.`
    : `${reason ? "Solve this" : `Read the log of \`${job}\` in the run`}, then ${again}.`;
  return `${asked ? ASKS : `**Forge stopped in the job \`${job}\`.**`}

**Reason:**${reason ? `\n\n${codeBlock(reason)}` : ` ${why}`}

**Next step:** ${next}
${cost ? `\n**Estimated cost:** ${costText(cost)}.\n` : ""}
[Open the run](${runUrl})${cost ? `\n\n${writeRecords(records)}\n\n${writeCosts([cost])}` : ""}`;
}

// A line of a stack trace of Node, Java or Python, also when it is inside a JSON string.
const TRACE =
  /(^|\\n)[ \t]*at [^\n]*[:(]|Traceback \(most|^[ \t]*File "[^\n]+", line \d|\.[a-z]\w*:\d+(:\d+)?\)?:?$/m;

/** Untrusted text without invisible characters and the values of `environment`. */
function hideValues(source: string, environment: NodeJS.ProcessEnv): string {
  let text = source.replace(/\r\n?/g, "\n").replace(/[^\P{C}\n\t]/gu, "");
  const values = Object.entries(environment)
    .flatMap(([name, value]) => (value ? [{ name, value }] : []))
    // Short values and plain words, such as "implement", also occur in normal text.
    .filter(
      ({ name, value }) =>
        value.length >= 8 && (/KEY|TOKEN|SECRET|PASS/i.test(name) || /[^a-z-]/i.test(value)),
    )
    .sort((a, b) => b.value.length - a.value.length);
  for (const { name, value } of values) text = text.replaceAll(value, `[${name}]`);
  return text;
}

/**
 * What a failed test said, for the agent of the next round: without the values of `environment`,
 * colors and commands for the runner, and not longer than the results may have it.
 */
export function cleanMessage(source: string, environment: NodeJS.ProcessEnv = {}): string {
  const text = cleanOutput(source, environment);
  return text.length > MAX_TEST_MESSAGE ? `${text.slice(0, MAX_TEST_MESSAGE - 1)}…` : text;
}

/** The same for the output of a command, which says at its end what went wrong. */
export function cleanEnd(source: string, environment: NodeJS.ProcessEnv = {}): string {
  const text = cleanOutput(source, environment);
  // What the cut leaves can start with a command, so it goes behind a mark.
  return text.length > MAX_TEST_MESSAGE ? `…${text.slice(1 - MAX_TEST_MESSAGE)}` : text;
}

/** A long output. The caller cuts it. */
export const cleanLog = (source: string, environment: NodeJS.ProcessEnv = {}): string =>
  cleanOutput(source, environment);

function cleanOutput(source: string, environment: NodeJS.ProcessEnv): string {
  const plain = source.replace(/\p{Cc}\[[\d;]*m/gu, "");
  return withoutCommands(hideValues(plain, environment)).trim();
}

/**
 * Untrusted text without stack traces, invisible characters and the values of `environment`, and
 * not too long. Empty when nothing is left.
 */
export function cleanReason(
  source: string,
  environment: NodeJS.ProcessEnv = {},
  most = 1_500,
): string {
  const kept = hideValues(source, environment)
    .slice(0, 20_000)
    .split(/\n[ \t]*\n/)
    .filter((paragraph) => paragraph.trim() && !TRACE.test(paragraph))
    .join("\n\n");
  const lines = kept.slice(0, most).split("\n").slice(0, 40).join("\n").trimEnd();
  return lines.length < kept.trimEnd().length ? `${lines}…` : lines;
}

/** In a code block GitHub does not act on mentions, links or Markdown. */
export function codeBlock(text: string): string {
  const wrapped = text.replace(/(?=.{101})(.{1,100}) /g, "$1\n");
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${wrapped}\n${fence}`;
}
