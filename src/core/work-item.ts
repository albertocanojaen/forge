import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { startSetupSchema } from "./config.js";
import { KINDS } from "./kind.js";

export const workItemSchema = z.strictObject({
  issue: z.int().positive(),
  title: z.string().min(1),
  story: z.string(),
  criteria: z
    .array(z.strictObject({ id: z.string().regex(/^AC[1-9]\d*$/), text: z.string().min(1) }))
    .min(1),
  readFirst: z.string(),
  outOfScope: z.string(),
  baseSha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  /** From the labels and the title. Missing when they do not say it. */
  kind: z.enum(KINDS).optional(),
  /** What the person who started the run chose. Never from the issue. */
  setup: startSetupSchema.optional(),
  /** What ForgeDev decided by itself and why, for the proof. It has no text of the story. */
  decision: z
    .string()
    .regex(/^[\w .,:;'"()%$/-]{1,1000}$/)
    .optional(),
});

export type WorkItem = z.infer<typeof workItemSchema>;

/** The issue as GitHub gives it. `body` is null when nobody wrote a description. */
export type IssueInput = { issue: number; title: string; body: string | null; baseSha: string };

export class WorkItemError extends Error {
  override name = "WorkItemError";
}

const HOW_TO_ADD = `Add a section like this to the issue and run again:

## Acceptance criteria

- AC1: Given an empty cart, when I open the shop, then the page says "Your cart is empty".`;

/** Turns the untrusted text of an issue into the task for the agent, without its hidden text. */
export function parseWorkItem({ issue, title, body, baseSha }: IssueInput): WorkItem {
  const visibleTitle = oneLine(removeHidden(title));
  if (!visibleTitle) {
    throw new WorkItemError("The issue title is empty. Write a title and run again.");
  }
  const lines = removeDefinitions(removeHidden(body ?? "")).split(/\r\n?|[\n\u2028\u2029]/);
  const headings = findHeadings(lines);
  const story = section(lines, headings, STORY) ?? lines.slice(0, headings[0]?.line);
  const textOf = (name: RegExp) => (section(lines, headings, name) ?? []).join("\n").trim();
  const criteria = parseCriteria(section(lines, headings, CRITERIA) ?? []);

  return workItemSchema.parse({
    issue,
    title: visibleTitle,
    story: story.join("\n").trim(),
    criteria,
    readFirst: textOf(/^read first$/i),
    outOfScope: textOf(/^out of scope$/i),
    baseSha,
  });
}

/** Removes what a person does not see on GitHub: invisible characters and HTML comments. */
function removeHidden(source: string): string {
  const text = source.replace(/[\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFB]/gu, "");
  // One pass, so crafted text cannot make it slow. Checking the end of what is kept, not the
  // source, also finds a comment whose halves meet when the one between them is removed.
  const kept: string[] = [];
  const endsWith = (mark: string) =>
    [...mark].every((char, i) => kept[kept.length - mark.length + i] === char);
  let open: number | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    kept.push(char);
    if (open === undefined) {
      if (char === "-" && endsWith("<!--")) open = kept.length - 4;
    } else if (char === ">" && endsWith("-->")) {
      kept.length = open;
      open = undefined;
    }
  }
  if (open !== undefined) {
    throw new WorkItemError(
      'The issue has an HTML comment that is never closed. Add "-->" or remove "<!--" and run again.',
    );
  }
  return kept.join("");
}

/** What GitHub drops, or gives to the browser as something that it does not show. */
const NOT_SHOWN = [
  [/<[a-z][^<>]*\shidden(?=[\s=/>])/i, 'an HTML element with "hidden"'],
  [/<(?:video|audio|rp|input)(?=[\s/>])/i, "a <video>, <audio>, <rp> or <input> element"],
  [/<\?|<![a-z[]/i, 'HTML that starts with "<?" or "<!"'],
  [/^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*\[\^[^\][]+\]:/m, "a footnote"],
] as const;

/**
 * Removes the definitions of links, such as "[//]: # (text)", which GitHub never shows. It also
 * does so inside code, because a code block that ends earlier on GitHub could hide one.
 */
function removeDefinitions(text: string): string {
  for (const [pattern, what] of NOT_SHOWN) {
    if (pattern.test(text)) {
      throw new WorkItemError(
        `The issue has ${what}, and GitHub can hide the text in it. Write the text without it, also in code, and run again.`,
      );
    }
  }
  const kept: string[] = [];
  let at = 0;
  for (const { index } of text.matchAll(/^/gm)) {
    if (index < at) continue;
    DEFINITION.lastIndex = index;
    const [found, before = ""] = DEFINITION.exec(text) ?? [];
    // A definition ends at an empty line, so this one is normal text.
    if (found === undefined || /\n[ \t>]*\n/.test(found.trimEnd())) continue;
    // An empty list item keeps the text after it apart from the item before. An empty quote is nothing.
    kept.push(text.slice(at, index), before.replaceAll(">", ""));
    at = index + found.length;
  }
  return kept.join("") + text.slice(at);
}

/** The marks of lists and quotes before it, its label, its address and maybe a title. */
const DEFINITION = new RegExp(
  [
    /((?:[ \t]|>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))*)/,
    /\[(?:[^\][\\]|\\.){1,999}\]:[\s>]*?/,
    /(?:<[^<>\n]*>|[^\s<]\S*)/,
    /(?:[\s>]+(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\((?:[^()\\]|\\[\s\S])*\)))?/,
    /[ \t]*(?=[\r\n]|$)/,
  ]
    .map(({ source }) => source)
    .join(""),
  "y",
);

type Heading = { line: number; level: number; name: string };

function findHeadings(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | undefined;
  for (const [line, text] of lines.entries()) {
    const [, mark, rest = ""] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text) ?? [];
    if (fence) {
      if (mark?.startsWith(fence) && !rest.trim()) fence = undefined;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    const [, hashes, name = ""] = /^ {0,3}(#{1,6})\s+(.*)$/.exec(text) ?? [];
    if (hashes) {
      headings.push({
        line,
        level: hashes.length,
        name: name.replace(/(?<![\s#:*])[\s#:*]+$|^\*+/g, ""),
      });
    }
  }
  return headings;
}

/** The lines under a heading, up to the next heading of the same or a higher level. */
function section(lines: string[], headings: Heading[], name: RegExp): string[] | undefined {
  const start = headings.find((heading) => name.test(heading.name));
  if (!start) return undefined;
  const end = headings.find(({ line, level }) => line > start.line && level <= start.level);
  return lines.slice(start.line + 1, end?.line);
}

const STORY = /^(user )?story$/i;
const CRITERIA = /^(acceptance )?criteria$/i;

/** The line after the story, as `parseWorkItem` finds it. */
export function storyEnd(lines: string[]): number {
  const headings = findHeadings(lines);
  const start = headings.find(({ name }) => STORY.test(name));
  const end = start
    ? headings.find(({ line, level }) => line > start.line && level <= start.level)
    : headings[0];
  return end?.line ?? lines.length;
}

const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])(?:\s+(?:\[[ xX]\](?:\s+|$))?|$)(.*)$/;
const WITH_ID = /^\**AC0*([1-9]\d*)\**\s*[:.)–—-]\**\s*(.*)$/i;

function parseCriteria(lines: string[]): WorkItem["criteria"] {
  const items = splitItems(lines)
    .map((item) => {
      const [, number, text] = WITH_ID.exec(item) ?? [];
      return number ? { id: `AC${number}`, text: text ?? "" } : { id: undefined, text: item };
    })
    .filter(({ text }) => text);
  if (items.length === 0) {
    throw new WorkItemError(`The issue has no acceptance criteria. ${HOW_TO_ADD}`);
  }

  const used = new Set<string>();
  for (const { id } of items) {
    if (id && used.has(id)) {
      throw new WorkItemError(
        `${id} is used more than once. Give each criterion its own id, or remove the ids to number them in order, and run again.`,
      );
    }
    if (id) used.add(id);
  }
  let next = 1;
  return items.map(({ id, text }) => {
    if (id) return { id, text };
    while (used.has(`AC${next}`)) next += 1;
    return { id: `AC${next++}`, text };
  });
}

/**
 * One string per list item, line with an id or heading with an id. Without any of those, one per
 * paragraph.
 */
function splitItems(section: string[]): string[] {
  const lines: string[] = [];
  const items: string[][] = [];
  let indent: number | undefined;
  // All text under a heading such as "### AC1: ..." belongs to it, also a list.
  let underId = false;
  for (const line of section) {
    const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(line)?.[1]?.replace(/\s#+\s*$/, "");
    if (heading !== undefined) {
      const only = /^\**(AC\d+)[\s*]*$/i.exec(heading)?.[1];
      const title = only ? `${only}:` : heading;
      underId = WITH_ID.test(title);
      if (underId) items.push([title]);
      continue;
    }
    lines.push(line);
    const [, space = "", text] = LIST_ITEM.exec(line) ?? [];
    if (underId && !WITH_ID.test(text ?? line)) {
      items.at(-1)?.push(line);
      continue;
    }
    underId = false;
    if (text !== undefined && space.length <= (indent ?? space.length)) {
      indent ??= space.length;
      items.push([text]);
    } else if (WITH_ID.test(line)) {
      items.push([line]);
    } else {
      items.at(-1)?.push(line);
    }
  }
  if (items.length > 0) return items.map((item) => oneLine(item.join(" ")));
  return lines
    .join("\n")
    .split(/\n\s*\n/)
    .map(oneLine)
    .filter(Boolean);
}

/** The marks and the id before a criterion, and its text. */
const CRITERION =
  /^(\s*(?:(?:[-*+]|\d+[.)]|#{1,6})\s+)?(?:\[[ xX]\]\s+)?(?:\**AC\d+\**\s*[:.)–—-]\**\s*)?)(.*)$/i;

/**
 * The text of an issue with other words for some of its criteria, by their id. All else in it stays
 * as it is. Rejects what a run would read in another way.
 */
export function correctCriteria(
  { title, body }: { title: string; body: string },
  changes: Record<string, string>,
): string {
  const read = (from: string) =>
    parseWorkItem({ issue: 1, title, body: from, baseSha: "0".repeat(40) });
  const old = read(body);
  const wanted = old.criteria.map(({ id, text }) => ({ id, text: oneLine(changes[id] ?? text) }));
  const lines = body.split(/\r\n?|\n/);
  const headings = findHeadings(lines);
  const start = (headings.find(({ name }) => CRITERIA.test(name))?.line ?? lines.length) + 1;
  let from = start;
  for (const [i, { text }] of old.criteria.entries()) {
    const found = findText(lines, from, text);
    const next = wanted[i]?.text;
    if (!found || next === undefined) break;
    if (next !== text) lines.splice(found.line, found.count, found.marks + next);
    from = found.line + (next === text ? found.count : 1);
  }
  const changed = lines.join("\n");
  try {
    if (isDeepStrictEqual(read(changed), { ...old, criteria: wanted })) return changed;
  } catch (error) {
    if (!(error instanceof WorkItemError)) throw error;
  }
  throw new WorkItemError(
    "Forge cannot put these criteria in the issue exactly like this, so nothing changed. Write each one as one plain line, or edit the issue on GitHub.",
  );
}

/** Where a criterion is, which can have several lines. */
function findText(lines: string[], from: number, text: string) {
  for (let line = from; line < lines.length; line += 1) {
    if (!lines[line]?.trim()) continue;
    const [, marks = "", rest = ""] = CRITERION.exec(lines[line] ?? "") ?? [];
    let whole = rest;
    for (let count = 1; text.startsWith(oneLine(whole)); count += 1) {
      if (oneLine(whole) === text) return { line, count, marks };
      if (line + count >= lines.length) break;
      whole += ` ${lines[line + count]}`;
    }
  }
  return undefined;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
