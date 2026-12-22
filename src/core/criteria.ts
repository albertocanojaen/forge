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
