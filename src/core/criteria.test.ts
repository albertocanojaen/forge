import { expect, it } from "vitest";
import { criteriaIn, criterionResultSchema, matchCriteria, olderTests } from "./criteria.js";
import { parseJUnit, type TestResults } from "./test-report.js";

type Mark = "passed" | "failed" | "skipped";

/** Real JUnit, so these tests also cover how the ids are read from the names. */
function results(...tests: [name: string, status: Mark][]): TestResults {
  const marks = { passed: "", failed: "<failure/>", skipped: "<skipped/>" };
  const cases = tests.map(
    ([name, status]) => `<testcase name="${name}">${marks[status]}</testcase>`,
  );
  return { report: parseJUnit(`<testsuite>${cases.join("")}</testsuite>`) };
}

const criteria = (...ids: string[]) => ids.map((id) => ({ id, text: `Text of ${id}` }));

/** The status of AC1 alone. */
const statusOf = (found: TestResults, screenshots: string[] = []) =>
  matchCriteria(criteria("AC1"), found, screenshots)[0]?.status;

it("AC1 is proven by a passing test with the id in its name", () => {
  const matched = matchCriteria(criteria("AC1"), results(["cart > AC1 shows it", "passed"]), []);
  expect(matched).toEqual([
    {
      id: "AC1",
      text: "Text of AC1",
      status: "proven",
      tests: ["cart > AC1 shows it"],
      screenshots: [],
    },
  ]);
  expect(criterionResultSchema.array().parse(matched)).toEqual(matched);
});

it("AC1 lets one test prove each criterion that it names, and lists a repeated name once", () => {
  const found = results(["AC1 and AC3 work", "passed"], ["AC1 and AC3 work", "passed"]);
  const matched = matchCriteria(criteria("AC1", "AC2", "AC3"), found, []);
  expect(matched.map(({ status }) => status)).toEqual(["proven", "no_proof", "proven"]);
  expect(matched[0]?.tests).toEqual(["AC1 and AC3 work"]);
});

it("AC2 fails when one test passes and one fails, in any order", () => {
  expect(statusOf(results(["AC1 a", "passed"], ["AC1 b", "failed"]))).toBe("failed");
  expect(statusOf(results(["AC1 a", "failed"], ["AC1 b", "passed"]))).toBe("failed");
  // For example, the same test in two browsers.
  expect(statusOf(results(["AC1 a", "passed"], ["AC1 a", "failed"]))).toBe("failed");
  expect(statusOf(results(["AC1 a", "failed"], ["AC1 b", "skipped"]))).toBe("failed");
});

it("AC3 gives no proof without a test, also when there is a screenshot", () => {
  const found = results(["shows the total", "passed"]);
  expect(matchCriteria(criteria("AC1"), found, ["AC1-cart.png"])).toEqual([
    {
      id: "AC1",
      text: "Text of AC1",
      status: "no_proof",
      tests: [],
      screenshots: ["AC1-cart.png"],
    },
  ]);
});

it("AC3 does not count a skipped test as proof", () => {
  const skipped = matchCriteria(criteria("AC1"), results(["AC1 a", "skipped"]), []);
  expect(skipped).toMatchObject([{ status: "no_proof", tests: [] }]);
  const both = results(["AC1 a", "passed"], ["AC1 b", "skipped"]);
  expect(matchCriteria(criteria("AC1"), both, [])).toMatchObject([
    { status: "proven", tests: ["AC1 a"] },
  ]);
});

it("AC3 gives no proof for any criterion when there are no test results", () => {
  const matched = matchCriteria(criteria("AC1", "AC2"), { problem: "bad_junit" }, []);
  expect(matched.map(({ status }) => status)).toEqual(["no_proof", "no_proof"]);
});

it("AC4 never mixes up AC1 and AC10", () => {
  const both = criteria("AC1", "AC10");
  const screenshots = ["AC10-b.png", "evidence/AC1-a.png"];
  expect(
    matchCriteria(both, results(["AC1 a", "passed"], ["AC10 b", "failed"]), screenshots),
  ).toMatchObject([
    { status: "proven", tests: ["AC1 a"], screenshots: ["evidence/AC1-a.png"] },
    { status: "failed", tests: ["AC10 b"], screenshots: ["AC10-b.png"] },
  ]);
  expect(matchCriteria(both, results(["AC10 b", "passed"]), [])).toMatchObject([
    { status: "no_proof" },
    { status: "proven" },
  ]);
});

it.each([
  ["AC1", ["AC1"]],
  ["(AC1): total, AC10.", ["AC1", "AC10"]],
  ["test_AC1_shows_total", ["AC1"]],
  ["AC1-AC3", ["AC1", "AC3"]],
  ["XAC1 AC1x 2AC1 AC100", ["AC100"]],
  ["ac1 AC01 AC0 AC 1 AC", []],
  ["éAC1 AC1é AC1\u0301 AC1² AC1\u0663", []],
  // A person sees "AC10" here.
  ["AC1\u200B0 AC1\u2060x", []],
])("AC4 finds only whole ids in %j", (name, ids) => {
  expect(criteriaIn(name)).toEqual(ids);
});

it("AC4 gives a screenshot only to the id at the start of its file name", () => {
  const files = [
    "AC1.png",
    "AC1_b.png",
    "evidence/AC1-AC2.png",
    "AC1/cart.png",
    "cart-AC1.png",
    "AC1x-AC1.png",
    "AC10-AC1.png",
  ];
  const [first, second] = matchCriteria(criteria("AC1", "AC2"), { problem: "no_junit" }, files);
  expect(first?.screenshots).toEqual(["AC1.png", "AC1_b.png", "evidence/AC1-AC2.png"]);
  expect(second?.screenshots).toEqual([]);
});

it.each([
  [
    "a new title",
    ['test("AC1 old", f)'],
    ['test("AC1 old", f)', 'test("AC1 new", f)'],
    "x > AC1 new",
    false,
  ],
  [
    "an old title",
    ['test("AC1 old", f)'],
    ['test("AC1 old", f)', 'test("AC1 new", f)'],
    "x > AC1 old",
    true,
  ],
  ["a line that moved", ['  test("AC1 old", f)'], ['test("AC1 old", f)'], "AC1 old", true],
  [
    "the same title again",
    ['it("AC1 a", f)'],
    ['it("AC1 a", f)', 'it("AC1 a", f)'],
    "AC1 a",
    false,
  ],
  [
    "a longer new title",
    ['it("AC1 a", f)'],
    ['it("AC1 a", f)', 'it("AC1 a b", f)'],
    "AC1 a b",
    false,
  ],
  [
    "a longer old title",
    ['it("AC1 a b", f)'],
    ['it("AC1 a b", f)', 'it("AC1 a", f)'],
    "AC1 a b",
    true,
  ],
  ["a value in an old title", ['it.each(x)("AC1 adds %s", f)'], [], "AC1 adds 3", true],
  ["a value in a new title", [], ["it(`AC1 adds $" + "{n}`, f)"], "AC1 adds 3", false],
  ["an old identifier", ["def test_AC1_total(self):"], [], "test_AC1_total", true],
  [
    "a new identifier",
    ["def test_AC1_total(self):"],
    ["def test_AC1_reset(self):"],
    "test_AC1_reset",
    false,
  ],
  ["an old suite", ['describe("AC1 cart", f)'], [], "AC1 cart > shows it", true],
  ["another id", ['it("AC10 a", f)'], [], "AC1 a", false],
  ["a name that no line has", ['it("AC1 a", f)'], [], "AC1 b", false],
])("AC2 AC4 of #337 knows if a test is an older one: %s", (_, before, now, name, older) => {
  expect(olderTests(before, now)(name, "AC1")).toBe(older);
});

it("AC4 of #337 decides for each id of a name", () => {
  const isOlder = olderTests(['it("AC1 AC2 a", f)'], ['it("AC1 AC2 a", f)', 'it("AC2 a", f)']);
  expect(["AC1", "AC2"].map((id) => isOlder("AC1 AC2 a", id))).toEqual([true, false]);
});
