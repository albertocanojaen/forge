import { z } from "zod";
import { criteriaIn } from "./criteria.js";
import { MAX_NEW_PACKAGES, newPackageSchema } from "./new-packages.js";
import { toolsSchema } from "./run-record.js";

/** In characters. */
export const MAX_TEST_MESSAGE = 1_000;

const testSchema = z.strictObject({
  name: z.string(),
  status: z.enum(["passed", "failed", "skipped"]),
  /** The criteria that the name of the test mentions, such as "AC1". */
  criteria: z.array(z.string().regex(/^AC[1-9]\d*$/)),
  /** Why it failed, when the file says it. Untrusted text. */
  message: z.string().min(1).max(MAX_TEST_MESSAGE).optional(),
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
/** One test can have several, such as one for each subtest that failed. */
type Marks = Record<"failed" | "skipped", number>;

const STATUSES = ["passed", "failed", "skipped"] as const;

type OpenTag = {
  tag: string;
  attributes: Map<string, string>;
  /** The totals and the marks of the file when this tag started. */
  before: Totals;
  marksBefore: Marks;
  status: Status;
  /** Of a failure: what is in the tag. */
  text: string;
  /** Of a test: the first thing that a failure in it says. */
  message: string;
};

const NAME = "[A-Za-z_][\\w:.-]*";
const ATTRIBUTE = `\\s+(${NAME})\\s*=\\s*("[^"<]*"|'[^'<]*')`;
const START_TAG = new RegExp(`<(${NAME})((?:${ATTRIBUTE})*)\\s*(/?)>`, "y");
const END_TAG = new RegExp(`</(${NAME})\\s*>`, "y");

/**
 * Reads a JUnit file. The file is untrusted: this throws on everything that is not plain, complete
 * XML, and there are no entities except the ones that XML itself has. The errors hold no text from
 * the file. `clean` gets the whole message of a failed test and makes it short.
 */
export function parseJUnit(
  xml: string,
  clean = (message: string) => message.slice(0, MAX_TEST_MESSAGE),
): TestReport {
  const tests: TestReport["tests"] = [];
  const totals: Totals = { passed: 0, failed: 0, skipped: 0 };
  const marks: Marks = { failed: 0, skipped: 0 };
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
      const { status, message } = element;
      tests.push({ name, status, criteria: criteriaIn(name), ...(message && { message }) });
      totals[element.status]++;
    } else if (isSuite(element.tag)) {
      checkCounts(element, totals, marks);
    } else if (isFailure(element.tag)) {
      const parent = open.at(-1);
      const said = element.attributes.get("message")?.trim() || element.text;
      if (parent?.tag === "testcase" && !parent.message) parent.message = clean(said);
    }
  };

  for (;;) {
    const next = xml.indexOf("<", at);
    if (open.length === 0 && xml.slice(at, next === -1 ? undefined : next).trim()) {
      throw new Error("There is text outside the XML.");
    }
    if (next === -1) break;
    const inside = open.at(-1);
    const isSaid = inside !== undefined && isFailure(inside.tag);
    if (isSaid) inside.text += decodeOrKeep(xml.slice(at, next));
    at = next;
    if (xml.startsWith("<!--", at)) {
      at += 4;
      skipTo("-->");
    } else if (xml.startsWith("<?", at)) {
      skipTo("?>");
    } else if (open.length > 0 && xml.startsWith("<![CDATA[", at)) {
      skipTo("]]>");
      if (isSaid) inside.text += xml.slice(next + "<![CDATA[".length, at - "]]>".length);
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
        if (hasRoot || !isSuite(tag) || tag === NODE_FILE)
          throw new Error("This is not a JUnit file.");
        hasRoot = true;
      }
      if ((isSuite(tag) || tag === "testcase") && parent && !isSuite(parent.tag)) {
        throw new Error("A test or suite is in a place where it does not belong.");
      }
      if (parent?.tag === "testcase") {
        if (isFailure(tag)) {
          parent.status = "failed";
          marks.failed++;
        } else if (tag === "skipped") {
          if (parent.status === "passed") parent.status = "skipped";
          marks.skipped++;
        }
      }
      const attributes = readAttributes(source);
      // GoogleTest marks a test that did not run only with an attribute.
      const ran = !["status", "result"].some((name) =>
        /^(notrun|skipped|suppressed|disabled)$/i.test(attributes.get(name) ?? ""),
      );
      const status = ran ? "passed" : "skipped";
      const before = { before: { ...totals }, marksBefore: { ...marks } };
      const element: OpenTag = { tag, attributes, ...before, status, text: "", message: "" };
      if (selfClosing) close(element);
      else open.push(element);
    }
  }
  if (!hasRoot || open.length > 0) throw new Error("The XML is empty or not complete.");
  if (tests.length === 0) throw new Error("The file has no tests.");
  return { ...totals, tests };
}

/** For those who only need to know what failed. */
export const withoutMessages = (report: TestReport): TestReport => ({
  ...report,
  tests: report.tests.map(({ message: _, ...test }) => test),
});

/** All tests of several reports as one. */
export function joinReports(reports: TestReport[]): TestReport {
  const totals: Totals = { passed: 0, failed: 0, skipped: 0 };
  for (const report of reports) {
    for (const status of STATUSES) totals[status] += report[status];
  }
  return { ...totals, tests: reports.flatMap(({ tests }) => tests) };
}

/** Node writes "undefined" around a file whose last hook failed. It is no root, so only inside one. */
const NODE_FILE = "undefined";

function isSuite(tag: string): boolean {
  return tag === "testsuites" || tag === "testsuite" || tag === NODE_FILE;
}

const isFailure = (tag: string) => tag === "failure" || tag === "error";

/**
 * A suite that names more tests or problems than it lists is not complete. Only pytest counts each
 * subtest as a test and lists it as a part of its test: one that passed not at all, and the others
 * as a mark. So there the marks must be complete, and a problem can never be missing.
 */
function checkCounts({ attributes, before, marksBefore }: OpenTag, totals: Totals, marks: Marks) {
  const declared = (name: string) => {
    const value = attributes.get(name) ?? "0";
    if (!/^\d+$/.test(value)) throw new Error("A suite has a count that is not a number.");
    return Number(value);
  };
  const listed = (status: Status) => totals[status] - before[status];
  const isPytest = attributes.get("name") === "pytest";
  const problems = (status: keyof Marks) =>
    isPytest ? marks[status] - marksBefore[status] : listed(status);
  const all = listed("passed") + listed("failed") + listed("skipped");
  if (
    (declared("tests") > all && !(isPytest && all > 0)) ||
    declared("failures") + declared("errors") > problems("failed") ||
    declared("skipped") > problems("skipped")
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

/** For text that nothing depends on, so a wrong entity in it does not make the file useless. */
function decodeOrKeep(text: string): string {
  try {
    return decode(text);
  } catch {
    return text;
  }
}

/** What `verify` leaves for the jobs after it. */
export const RESULTS_FILE = "test-results.json";
export const MAX_RESULTS_BYTES = 5_000_000;

/** Fixed texts, because code of the agent could write any other text into the file. */
export const TEST_PROBLEMS = {
  install_failed: "The install command failed or took too long, so no test ran.",
  no_junit: "The test command left no JUnit file at a path that `app.junit` of `forge.yml` names.",
  bad_junit: "The JUnit file is broken, too large or not complete.",
  tests_incomplete:
    "The test command failed or took too long, but the JUnit file has no failed test or another file may be missing. Some tests may not have run.",
  crashed:
    "Node itself crashed twice in the test command, which says nothing about the tests. Run the story again.",
  bad_results: "The file with the test results is missing or not valid.",
} as const;

export type TestProblem = keyof typeof TEST_PROBLEMS;

export const MAX_CHECKS = 10;
/** In characters. */
export const MAX_CHECK_COMMAND = 500;

/** A linter can name many files, so this is longer than for a test. With the marks of what is cut. */
const MAX_CHECK_MESSAGE = 6_010;

const checkSchema = z.strictObject({
  command: z.string().min(1).max(MAX_CHECK_COMMAND),
  /** "unfinished" says nothing about the code: there was too little time, or Node itself crashed. */
  status: z.enum(["passed", "failed", "unfinished"]),
  /** What one that failed printed, from the first trouble on. Untrusted text. */
  message: z.string().min(1).max(MAX_CHECK_MESSAGE).optional(),
});
export type Check = z.infer<typeof checkSchema>;

/** Only there when `app.checks` has commands and the install went well. */
const checks = z.array(checkSchema).min(1).max(MAX_CHECKS).optional();

/** What CI ran them with. Code of the agent ran next to this file, so it is no proof. */
const tools = toolsSchema.optional();

/** What the story asks for and the repo did not have. Only there when something is new. */
const packages = z.array(newPackageSchema).min(1).max(MAX_NEW_PACKAGES).optional();

export const testResultsSchema = z.union([
  z.strictObject({ report: testReportSchema, checks, packages, tools }),
  z.strictObject({
    problem: z.enum(Object.keys(TEST_PROBLEMS) as [TestProblem, ...TestProblem[]]),
    /** The end of the output, when the install or the tests failed. Untrusted text. */
    message: z.string().min(1).max(MAX_TEST_MESSAGE).optional(),
    checks,
    packages,
    tools,
  }),
]);

export type TestResults = z.infer<typeof testResultsSchema>;

export type FailedStage = { stage: "install" | "tests" | "report" | "checks"; reason: string };

/** The first stage that did not go well. Without one, everything passed. */
export function failedStage(results: TestResults): FailedStage | undefined {
  if ("problem" in results) {
    const { problem } = results;
    const stage =
      problem === "install_failed"
        ? "install"
        : problem === "crashed" || problem === "tests_incomplete"
          ? "tests"
          : "report";
    return { stage, reason: TEST_PROBLEMS[problem] };
  }
  const { failed, passed } = results.report;
  if (failed > 0) return { stage: "tests", reason: `${failed} tests failed.` };
  if (passed === 0) return { stage: "tests", reason: "No test passed." };
  const open = results.checks?.find(({ status }) => status !== "passed");
  return open && { stage: "checks", reason: `${JSON.stringify(open.command)} ${open.status}.` };
}
