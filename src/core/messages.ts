import { parseWorkItem, storyEnd, WorkItemError } from "./work-item.js";

/** What a person wrote to the agent. It is a part of the story, because a run reads only that. */
export type Message = { date: string; text: string };

/** In characters. Enough for the output of a test. */
export const MAX_MESSAGE = 20_000;
/** GitHub takes 65,536 for an issue. */
const MAX_BODY = 65_000;
const NOTE = "It counts more than the text above it.";
const MESSAGE = /^\*\*Message of (\d{4}-\d{2}-\d{2})\.\*\* .*\n\n((?:>.*(?:\n|$))+)/gm;

export const messagesIn = (body: string): Message[] =>
  [...body.replace(/\r\n?/g, "\n").matchAll(MESSAGE)].map(([, date = "", quote = ""]) => ({
    date,
    text: quote.trimEnd().replace(/^> ?/gm, ""),
  }));

/**
 * The text of an issue with one more message at the end of its story. As a quote, so that no line of
 * it can start another part of the issue. Rejects what the agent would not get exactly like this.
 */
export function addMessage(
  { title, body }: { title: string; body: string },
  message: string,
  now: Date,
): string {
  const text = message
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    // A run drops these. Some are a part of an emoji.
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim();
  if (!text) throw new WorkItemError("The message is empty. Write what the agent should change.");
  const next = withQuote({ title, body }, text, now);
  if (next === undefined) {
    throw new WorkItemError(
      "The agent would not get this message as you wrote it. Write it without links in square brackets and without HTML.",
    );
  }
  if (next.length > MAX_BODY) {
    throw new WorkItemError(
      "The story has no room for this message, because GitHub takes 65,536 characters for an issue. Write a shorter one, or remove old messages from the issue.",
    );
  }
  return next;
}

/** Gives nothing when the agent would read something else than `text`. */
function withQuote({ title, body }: { title: string; body: string }, text: string, now: Date) {
  const quote = text
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const lines = body.split(/\r\n?|\n/);
  const at = storyEnd(lines);
  const next = [
    lines.slice(0, at).join("\n").trimEnd(),
    `**Message of ${now.toISOString().slice(0, 10)}.** ${NOTE}`,
    quote,
    lines.slice(at).join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  const read = (from: string) =>
    parseWorkItem({ issue: 1, title, body: from, baseSha: "0".repeat(40) });
  const old = read(body);
  try {
    const changed = read(next);
    const same = JSON.stringify(old.criteria) === JSON.stringify(changed.criteria);
    return same && changed.story.includes(quote) ? next : undefined;
  } catch (error) {
    if (error instanceof WorkItemError) return undefined;
    throw error;
  }
}
