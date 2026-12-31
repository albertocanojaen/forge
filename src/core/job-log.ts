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

const linesOf = (log: string) => log.split(/\r\n?|\n/).map((line) => line.replace(TIME, ""));

/** What each command of `app.checks` printed that did not go well, from the log of `verify`. */
export function openCommands(log: string): { command: string; said: string }[] {
  const lines = linesOf(log);
  const names = lines.flatMap((line) => {
    const [, name] = /^Check (".*"): (?:failed|unfinished)\.$/.exec(line) ?? [];
    try {
      return name ? [String(JSON.parse(name))] : [];
    } catch {
      return [];
    }
  });
  return [...new Set(names)].map((command) => {
    // The last one, because a command runs again after a crash of Node.
    const start = lines.lastIndexOf(`Running: ${command}`);
    // Forge puts a line with "::" and a random text before and after what a command prints.
    const rest = start === -1 ? [] : lines.slice(start + 2);
    const end = rest.findIndex((line) => /^::(?:\*{3}|[0-9a-f-]{36})::$/.test(line));
    return { command, said: excerptOf(rest.slice(0, end === -1 ? undefined : end).join("\n")) };
  });
}
const FILE = /\w\.\w+(?::\d+.*)?$/;

/**
 * What the step that failed printed, from the log of a job of GitHub Actions. Untrusted text: code
 * of the agent can print anything.
 */
export function excerptOf(log: string): string {
  const lines = linesOf(log);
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

/** What a command of the project said, for the agent that corrects it. */
export const cleanCommand = (output: string, environment: NodeJS.ProcessEnv = {}): string =>
  shorten(cleanLog(output, environment).replace(/\n\s*(?=\n)/g, ""));

function shorten(text: string): string {
  if (text.length <= MAX_EXCERPT) return text;
  const lines = text.split("\n");
  const trouble = Math.max(
    lines.findIndex((line) => TROUBLE.test(line)),
    0,
  );
  // Some tools name the file in the line before.
  const first = FILE.test(lines[trouble - 1] ?? "") ? trouble - 1 : trouble;
  const from = lines.slice(first).join("\n");
  if (from.length <= MAX_EXCERPT) return `…\n${from}`;
  const room = MAX_EXCERPT - END - 10;
  // Whole lines, unless one line is longer than the room.
  const start = from.slice(0, room).replace(/\n[^\n]*$/, "");
  const end = from.slice(-END).replace(/^[^\n]*\n(?=.)/, "");
  return `…\n${start}\n…\n${end}`;
}
