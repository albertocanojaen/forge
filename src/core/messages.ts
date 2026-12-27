import { parseWorkItem, storyEnd, WorkItemError } from "./work-item.js";

/** What a person wrote to the agent. It is a part of the story, because a run reads only that. */
export type Message = { date: string; text: string };

export const MAX_MESSAGE = 4_000;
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
  const [old, changed] = [read(body), read(next)];
  const same = JSON.stringify(old.criteria) === JSON.stringify(changed.criteria);
  if (same && changed.story.includes(quote)) return next;
  throw new WorkItemError(
    "The agent would not get this message as you wrote it. Write it without links in square brackets and without HTML.",
  );
}
