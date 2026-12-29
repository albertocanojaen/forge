import { cleanLog } from "./failure.js";

/** In characters. A person reads it before it goes to the agent. */
export const MAX_EXCERPT = 6_000;
/** The end often has only a sum, so most of the room is for where the trouble starts. */
const END = 1_500;

const TIME = /^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/;
/** Lines that say nothing to somebody who has the code: markers, and the steps of a stack trace. */
const NOISE = /^##\[(?:group|endgroup)\]|^\s+at .*(?::\d+|[<(].*[)>])|^\s*\w+: undefined,?$|^\s*$/;
/** "fail 0" in a sum is no trouble, so the words count only as tools write them for a failure. */
const TROUBLE = /[✖✗❌]|^\s*×|\bFAIL(?:ED)?\b|\bnot ok\b|(?:^|\s)\w*[Ee]rror\b[:[ ]/;

/**
 * What the step that failed printed, from the log of a job of GitHub Actions. Untrusted text: code
 * of the agent can print anything.
 */
export function excerptOf(log: string): string {
  const lines = log.split(/\r\n?|\n/).map((line) => line.replace(TIME, ""));
  const last = lines.findLastIndex((line) => line.startsWith("##[error]"));
  const end = last === -1 ? lines.length : last;
  const start = lines.slice(0, end).findLastIndex((line) => line.startsWith("##[group]Run "));
  const [name = "", ...step] = lines.slice(Math.max(start, 0), end + (last === -1 ? 0 : 1));
  // GitHub shows the command, the shell and the variables there. The first line has the command.
  const intro = start === -1 ? -1 : step.indexOf("##[endgroup]");
  const said = [name.replace("##[group]", ""), ...step.slice(intro + 1)]
    .filter((line) => !NOISE.test(line))
    .map((line) => line.replace("##[error]", "").trimEnd())
    .join("\n");
  return shorten(visible(cleanLog(said).replace(/\p{Default_Ignorable_Code_Point}/gu, "")));
}

/**
 * GitHub hides some HTML and the definitions of links, so a message with them is refused. A log can
 * have text that looks like that, and gets a space or a mark that keeps it visible.
 */
const visible = (text: string) =>
  text
    .replace(/<(?=[a-z!?/])/gi, "< ")
    .replace(/^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)\[/gm, "$1\\[");

function shorten(text: string): string {
  if (text.length <= MAX_EXCERPT) return text;
  const lines = text.split("\n");
  const first = Math.max(
    lines.findIndex((line) => TROUBLE.test(line)),
    0,
  );
  const from = lines.slice(first).join("\n");
  if (from.length <= MAX_EXCERPT) return `…\n${from}`;
  const room = MAX_EXCERPT - END - 10;
  // Whole lines, unless one line is longer than the room.
  const start = from.slice(0, room).replace(/\n[^\n]*$/, "");
  const end = from.slice(-END).replace(/^[^\n]*\n(?=.)/, "");
  return `…\n${start}\n…\n${end}`;
}
