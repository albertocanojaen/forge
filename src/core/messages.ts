import { parseWorkItem, storyEnd, WorkItemError } from "./work-item.js";

/** What a person wrote to the agent. It is a part of the story, because a run reads only that. */
export type Message = { date: string; text: string };

/** In characters. Enough for the output of a test. */
export const MAX_MESSAGE = 20_000;
/** GitHub takes 65,536 for an issue. */
const MAX_BODY = 65_000;
const NOTE = "It counts more than the text above it.";
/** For a message that stays when a person writes the story again. */
const OLDER = "The story was refined after it, so the story and the criteria count more.";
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
  const next = withQuote({ title, body }, text, now.toISOString().slice(0, 10));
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

/**
 * A refined text with the messages of the one before it. The next run still knows them, and goes on
 * from the last code, but they do not change what the person refined.
 */
export function keepMessages(
  { title, body }: { title: string; body: string },
  messages: Message[],
): string {
  const next = messages.reduce<string | undefined>(
    (text, { date, text: message }) =>
      text === undefined ? undefined : withQuote({ title, body: text }, message, date, OLDER),
    body,
  );
  if (next === undefined || next.length > MAX_BODY) {
    throw new WorkItemError(
      "The refined story has no room for the messages of the old one, or a run would not read them. Remove old messages from the issue, and check the plan again.",
    );
  }
  return next;
}

/** Gives nothing when the agent would read something else than `text`. */
function withQuote(
  { title, body }: { title: string; body: string },
  text: string,
  date: string,
  note = NOTE,
) {
  const quote = text
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const lines = body.split(/\r\n?|\n/);
  const at = storyEnd(lines);
  const next = [
    lines.slice(0, at).join("\n").trimEnd(),
    `**Message of ${date}.** ${note}`,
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
