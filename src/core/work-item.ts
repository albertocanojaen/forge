import { z } from "zod";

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
  const lines = removeHidden(body ?? "").split(/\r\n?|[\n\u2028\u2029]/);
  const headings = findHeadings(lines);
  const story = section(lines, headings, /^(user )?story$/i) ?? lines.slice(0, headings[0]?.line);
  const textOf = (name: RegExp) => (section(lines, headings, name) ?? []).join("\n").trim();
  const criteria = parseCriteria(section(lines, headings, /^(acceptance )?criteria$/i) ?? []);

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

/** One string per list item or line with an id. Without any of those, one per paragraph. */
function splitItems(section: string[]): string[] {
  const lines = section.filter((line) => !/^ {0,3}#{1,6}\s/.test(line));
  const items: string[][] = [];
  let indent: number | undefined;
  for (const line of lines) {
    const [, space = "", text] = LIST_ITEM.exec(line) ?? [];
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

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
