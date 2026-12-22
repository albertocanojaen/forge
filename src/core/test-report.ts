import { z } from "zod";

const testSchema = z.strictObject({
  name: z.string(),
  status: z.enum(["passed", "failed", "skipped"]),
  /** The criteria that the name of the test mentions, such as "AC1". */
  criteria: z.array(z.string().regex(/^AC[1-9]\d*$/)),
});

export const testReportSchema = z
  .strictObject({
    passed: z.int().nonnegative(),
    failed: z.int().nonnegative(),
    skipped: z.int().nonnegative(),
    tests: z.array(testSchema).min(1),
  })
  .refine(
    (report) => {
      const counted = { passed: 0, failed: 0, skipped: 0 };
      for (const { status } of report.tests) counted[status]++;
      return STATUSES.every((status) => counted[status] === report[status]);
    },
    { error: "the totals do not match the tests" },
  );

export type TestReport = z.infer<typeof testReportSchema>;
type Status = TestReport["tests"][number]["status"];
type Totals = Record<Status, number>;

const STATUSES = ["passed", "failed", "skipped"] as const;

type OpenTag = {
  tag: string;
  attributes: Map<string, string>;
  /** The totals of the file when this tag started. */
  before: Totals;
  status: Status;
};

const NAME = "[A-Za-z_][\\w:.-]*";
const ATTRIBUTE = `\\s+(${NAME})\\s*=\\s*("[^"<]*"|'[^'<]*')`;
const START_TAG = new RegExp(`<(${NAME})((?:${ATTRIBUTE})*)\\s*(/?)>`, "y");
const END_TAG = new RegExp(`</(${NAME})\\s*>`, "y");

/**
 * Reads a JUnit file. The file is untrusted: this throws on everything that is not plain, complete
 * XML, and there are no entities except the ones that XML itself has. The messages hold no text
 * from the file.
 */
export function parseJUnit(xml: string): TestReport {
  const tests: TestReport["tests"] = [];
  const totals: Totals = { passed: 0, failed: 0, skipped: 0 };
  const open: OpenTag[] = [];
  let hasRoot = false;
  let at = xml.startsWith("\uFEFF") ? 1 : 0;

  const skipTo = (end: string) => {
    const found = xml.indexOf(end, at);
    if (found === -1) throw new Error("The XML stops in the middle.");
    at = found + end.length;
  };
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(xml);
    if (!found) throw new Error("The XML has a tag that is not valid.");
    at = pattern.lastIndex;
    return found;
  };
  const close = (element: OpenTag) => {
    if (element.tag === "testcase") {
      const name = element.attributes.get("name");
      if (name === undefined) throw new Error("A test has no name.");
      tests.push({ name, status: element.status, criteria: criteriaIn(name) });
      totals[element.status]++;
    } else if (isSuite(element.tag)) {
      checkCounts(element, totals);
    }
  };

  for (;;) {
    const next = xml.indexOf("<", at);
    if (open.length === 0 && xml.slice(at, next === -1 ? undefined : next).trim()) {
      throw new Error("There is text outside the XML.");
    }
    if (next === -1) break;
    at = next;
    if (xml.startsWith("<!--", at)) {
      at += 4;
      skipTo("-->");
    } else if (xml.startsWith("<?", at)) {
      skipTo("?>");
    } else if (open.length > 0 && xml.startsWith("<![CDATA[", at)) {
      skipTo("]]>");
    } else if (xml.startsWith("<!", at)) {
      throw new Error("The XML has a DOCTYPE or another declaration, which is not allowed.");
    } else if (xml.startsWith("</", at)) {
      const element = open.pop();
      if (!element || match(END_TAG)[1] !== element.tag)
        throw new Error("The XML tags do not match.");
      close(element);
    } else {
      const [, tag = "", source = "", , , selfClosing] = match(START_TAG);
      const parent = open.at(-1);
      if (!parent) {
        if (hasRoot || !isSuite(tag)) throw new Error("This is not a JUnit file.");
        hasRoot = true;
      }
      if ((isSuite(tag) || tag === "testcase") && parent && !isSuite(parent.tag)) {
        throw new Error("A test or suite is in a place where it does not belong.");
      }
      if (parent?.tag === "testcase") {
        if (tag === "failure" || tag === "error") parent.status = "failed";
        if (tag === "skipped" && parent.status === "passed") parent.status = "skipped";
      }
      const attributes = readAttributes(source);
      // GoogleTest marks a test that did not run only with an attribute.
      const ran = !["status", "result"].some((name) =>
        /^(notrun|skipped|suppressed|disabled)$/i.test(attributes.get(name) ?? ""),
      );
      const status = ran ? "passed" : "skipped";
      const element: OpenTag = { tag, attributes, before: { ...totals }, status };
      if (selfClosing) close(element);
      else open.push(element);
    }
  }
  if (!hasRoot || open.length > 0) throw new Error("The XML is empty or not complete.");
  if (tests.length === 0) throw new Error("The file has no tests.");
  return { ...totals, tests };
}

function isSuite(tag: string): boolean {
  return tag === "testsuites" || tag === "testsuite";
}

/** A suite that names more tests or problems than it lists is not complete. */
function checkCounts({ attributes, before }: OpenTag, totals: Totals) {
  const declared = (name: string) => {
    const value = attributes.get(name) ?? "0";
    if (!/^\d+$/.test(value)) throw new Error("A suite has a count that is not a number.");
    return Number(value);
  };
  const listed = (status: Status) => totals[status] - before[status];
  if (
    declared("tests") > listed("passed") + listed("failed") + listed("skipped") ||
    declared("failures") + declared("errors") > listed("failed") ||
    declared("skipped") > listed("skipped")
  ) {
    throw new Error("The counts of a suite do not match the tests in it.");
  }
}

function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name = "", value = ""] of source.matchAll(new RegExp(ATTRIBUTE, "g"))) {
    if (attributes.has(name)) throw new Error("A tag has the same attribute twice.");
    attributes.set(name, decode(value.slice(1, -1)));
  }
  return attributes;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7});|#x([\da-fA-F]{1,6});|(amp|lt|gt|quot|apos);)?/g,
    (_, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name] ?? "";
      const code = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined;
      if (code === undefined || code > 0x10ffff) {
        throw new Error("The XML has an entity that is not allowed.");
      }
      return String.fromCodePoint(code);
    },
  );
}

/** The ids in a name. "AC10" is not "AC1", and neither is "XAC1". */
function criteriaIn(name: string): string[] {
  return [...new Set(name.match(/(?<![A-Za-z0-9])AC[1-9]\d*(?![A-Za-z0-9])/g))];
}

/** What `verify` leaves for the jobs after it. */
export const RESULTS_FILE = "test-results.json";
export const MAX_RESULTS_BYTES = 5_000_000;

/** Fixed texts, because code of the agent could write any other text into the file. */
const PROBLEMS = {
  install_failed: "The install command failed or took too long, so no test ran.",
  no_junit: "The test command left no JUnit file at the path `app.junit` of `forge.yml`.",
  bad_junit: "The JUnit file is broken, too large or not complete.",
  tests_incomplete:
    "The test command failed or took too long, but the JUnit file has no failed test. Some tests may not have run.",
  bad_results: "The file with the test results is missing or not valid.",
} as const;

export type TestProblem = keyof typeof PROBLEMS;

export const testResultsSchema = z.union([
  z.strictObject({ report: testReportSchema }),
  z.strictObject({ problem: z.enum(Object.keys(PROBLEMS) as [TestProblem, ...TestProblem[]]) }),
]);

export type TestResults = z.infer<typeof testResultsSchema>;

/** What to say on the issue about the tests, or `undefined` when they passed. */
export function testComment(results: TestResults, runUrl: string): string | undefined {
  const link = `[Open the run](${runUrl})`;
  if ("problem" in results) {
    return `**Forge has no test results for this run, so nothing counts as passed.**

**Reason:** ${PROBLEMS[results.problem]}

**Next step:** Read the log of \`verify\` in the run. The draft pull request is open, but its tests prove nothing yet.

${link}`;
  }
  const { passed, failed, skipped } = results.report;
  if (failed === 0 && passed > 0) return undefined;
  return `**${failed > 0 ? "Tests failed" : "No test passed"} on the draft pull request of this run.**

${failed} failed, ${passed} passed, ${skipped} skipped. The log of \`verify\` has the details.

${link}`;
}
