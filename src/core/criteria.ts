import { z } from "zod";
import type { TestResults } from "./test-report.js";
import type { WorkItem } from "./work-item.js";

export const criterionResultSchema = z.strictObject({
  id: z.string().regex(/^AC[1-9]\d*$/),
  text: z.string().min(1),
  status: z.enum(["proven", "failed", "no_proof"]),
  /** The names of the tests that ran for this criterion. Untrusted text. */
  tests: z.array(z.string()),
  /** The paths of its screenshots, as they were given. Untrusted text. */
  screenshots: z.array(z.string()),
});

export type CriterionResult = z.infer<typeof criterionResultSchema>;

// Letters and digits of any script, and characters that nobody sees, make it another word. "_" does
// not, because in many languages a test name is an identifier, such as "test_AC1_total".
const WORD = "[\\p{L}\\p{N}\\p{M}\\p{Default_Ignorable_Code_Point}]";
const ID = `(?<!${WORD})AC[1-9]\\d*(?!${WORD})`;
const IDS = new RegExp(ID, "gu");
const ID_AT_START = new RegExp(`^${ID}`, "u");

/** The ids in the name of a test. "AC10" is not "AC1", and neither is "XAC1". */
export function criteriaIn(name: string): string[] {
  return [...new Set(name.match(IDS))];
}

// A title ends at its quote or bracket, and what comes after "%", "$" or "{" is a value.
const TITLE = new RegExp(`(${ID})[^"'\`%${"$"}{}()<>\\\\]*`, "gu");

/** What the lines of code say from each id on, such as "AC1 shows the total". */
const titlesIn = (lines: string[]) =>
  lines.flatMap((line) =>
    // Every id starts its own title, so "AC1 AC2 x" has two.
    [...line.matchAll(IDS)].flatMap(({ index, 0: id }) => {
      TITLE.lastIndex = index;
      const [title = ""] = TITLE.exec(line) ?? [];
      return { id, title: title.trimEnd() };
    }),
  );

/**
 * Tells the tests of older stories from those of this one, because every story starts at AC1. It
 * gets the lines with an id from before the story and from now. A line that only moved is an older
 * one. A name that no line explains counts for this story.
 */
export function olderTests(before: string[], now: string[]) {
  const left = new Map<string, number>();
  for (const line of before) left.set(line.trim(), (left.get(line.trim()) ?? 0) + 1);
  const added = now.filter((line) => {
    const count = left.get(line.trim()) ?? 0;
    left.set(line.trim(), count - 1);
    return count <= 0;
  });
  const [older, newer] = [titlesIn(before), titlesIn(added)];
  /** The longest title that the name has is the one that made it. */
  const longest = (titles: typeof older, name: string, id: string) =>
    Math.max(
      0,
      ...titles
        .filter((one) => one.id === id && name.includes(one.title))
        .map((o) => o.title.length),
    );
  return (name: string, id: string) => longest(older, name, id) > longest(newer, name, id);
}

/**
 * Says for each criterion if the tests prove it. Only a test that passed is proof, and one that
 * failed outweighs it. Screenshots never change the status.
 */
export function matchCriteria(
  criteria: WorkItem["criteria"],
  results: TestResults,
  screenshots: string[],
): CriterionResult[] {
  const ran =
    "report" in results ? results.report.tests.filter(({ status }) => status !== "skipped") : [];
  return criteria.map(({ id, text }) => {
    const tests = ran.filter((test) => test.criteria.includes(id));
    const failed = tests.some(({ status }) => status === "failed");
    return {
      id,
      text,
      status: failed ? "failed" : tests.length > 0 ? "proven" : "no_proof",
      tests: [...new Set(tests.map(({ name }) => name))],
      screenshots: screenshots.filter((path) => idOfScreenshot(path) === id),
    };
  });
}

function idOfScreenshot(path: string): string | undefined {
  return ID_AT_START.exec(path.slice(path.lastIndexOf("/") + 1))?.[0];
}
