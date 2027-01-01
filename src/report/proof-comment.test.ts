import { expect, it } from "vitest";
import { readRecords, usedBy } from "../core/run-record.js";
import { PROOF_MARKER, type Proof, proofComment } from "./proof-comment.js";

const test = (name: string, criteria: string[], status: "passed" | "failed" = "passed") => ({
  name,
  status,
  criteria,
});
const report = (...tests: ReturnType<typeof test>[]) => {
  const failed = tests.filter(({ status }) => status === "failed").length;
  return { report: { passed: tests.length - failed, failed, skipped: 0, tests } };
};
const comment = (proof: Partial<Proof> = {}) =>
  proofComment({
    criteria: [{ id: "AC1", text: "The total is right" }],
    results: report(test("AC1 total", ["AC1"])),
    screenshots: { saved: ["AC1-cart.png"], skipped: [], complete: true },
    run: { costUsd: 0.4231, durationMs: 252_400 },
    commit: "abc123",
    runUrl: "https://github.test/run",
    resultsUrl: "https://github.test/results",
    screenshotsUrl: "https://github.test/screenshots",
    ...proof,
  });
const rows = (text: string) => text.match(/<tr><td>.*<\/tr>/g) ?? [];

it("AC1 AC4 starts with the table and ends with time, cost and links", () => {
  expect(comment()).toBe(`<table>
<tr><th>Criterion</th><th>Status</th><th>Tests</th><th>Screenshots</th></tr>
<tr><td><code>AC1</code> <code>The total is right</code></td><td>✅ proven</td><td><code>AC1 total</code></td><td><code>AC1-cart.png</code></td></tr>
</table>

**Proven** means that a new test with this id passed. Those from before this story do not count. It does not mean that a person checked it, or that the test is a good one.

**Tests:** 0 failed, 1 passed, 0 skipped.

**Time of the agent:** 4 min 12 s. **Estimated cost:** about $0.42.

Tested commit: abc123

[Open the run](https://github.test/run) · [All test results](https://github.test/results) · [All screenshots](https://github.test/screenshots)

${PROOF_MARKER}`);
});

it("AC1 has one row per criterion with its own status", () => {
  const criteria = ["AC1", "AC2", "AC3"].map((id) => ({ id, text: "x" }));
  const tests = [test("AC1 a", ["AC1"]), test("AC1 b", ["AC1"]), test("AC2", ["AC2"], "failed")];
  const text = comment({ criteria, results: report(...tests) });
  expect(rows(text)).toEqual([
    expect.stringContaining("✅ proven</td><td><code>AC1 a</code><br><code>AC1 b</code></td>"),
    expect.stringContaining("❌ failed</td><td>❌ <code>AC2</code></td><td>none</td>"),
    expect.stringContaining("⚠️ no proof</td><td>none</td><td>none</td>"),
  ]);
  expect(text).toContain("**Tests failed:** 1 failed, 2 passed, 0 skipped.");
});

it("AC1 marks the tests that failed and puts them first, before the limit of names", () => {
  const passed = Array.from({ length: 30 }, (_, i) => test(`AC1 ❌ ${i}`, ["AC1"]));
  const failed = [test("AC1 <b>", ["AC1"], "failed"), test("AC1 ❌ 0", ["AC1"], "failed")];
  const [row] = rows(comment({ results: report(...passed, ...failed) }));
  expect(row).toContain(
    "<td>❌ <code>AC1 ❌ 0</code><br>❌ <code>AC1 &lt;b&gt;</code><br><code>AC1 ❌ 1</code>",
  );
  expect(row?.match(/❌ <code>/g)).toHaveLength(2);
  expect(row).toContain("<br>11 more</td>");
});

it("AC1 proves nothing without test results, and says why", () => {
  const text = comment({ results: { problem: "no_junit" } });
  expect(text).not.toContain("✅");
  expect(text).toContain("nothing counts as proven.** The test command left no JUnit file");
});

it("AC1 says unknown and not none when the screenshots are not known", () => {
  const missing = comment({ screenshots: undefined });
  expect(rows(missing)[0]).toMatch(/<td>unknown<\/td><\/tr>$/);
  expect(missing).toContain("**Screenshots:** unknown");
  const partly = comment({ screenshots: { saved: [], skipped: [], complete: false } });
  expect(rows(partly)[0]).toMatch(/<td>unknown<\/td><\/tr>$/);
  expect(partly).toContain("could not look at all files");
});

it("AC1 names skipped screenshots with the reason, and says when the upload failed", () => {
  const skipped = [
    { file: "AC1 <b>.png", reason: "too_large" as const },
    { file: "evidence/", reason: "bad_folder" as const },
  ];
  const screenshots = { saved: ["AC1.png"], skipped, complete: true };
  const text = comment({ screenshots, screenshotsUrl: undefined });
  expect(text).toContain("<li><code>AC1 &lt;b&gt;.png</code>: It is larger than 5 MB.</li>");
  expect(text).toContain("The path <code>app.screenshots</code> of <code>forge.yml</code> is not");
  expect(text).toContain("could not be uploaded");
  expect(text).not.toContain("[All screenshots]");
});

it("AC3 keeps every name inside a code element of the table", () => {
  const evil = `AC1 @ana #1 | \\| \`x\` **b** [l](https://evil.test)\n\n</code></td></table>\r\n${PROOF_MARKER} &lt;\u202e\u200b\ud800`;
  const safe =
    "<code>AC1 @ana #1 | \\| `x` **b** [l](https://evil.test) &lt;/code&gt;&lt;/td&gt;&lt;/table&gt; &lt;!-- forge:proof --&gt; &amp;lt;</code>";
  const text = comment({
    criteria: [{ id: "AC1", text: evil }],
    results: report(test(evil, ["AC1"])),
    screenshots: {
      saved: ["AC1 @ana|<b>.png"],
      skipped: [{ file: evil, reason: "link" }],
      complete: true,
    },
  });
  expect(text.split(safe)).toHaveLength(4);
  expect(text).toContain("<td><code>AC1 @ana|&lt;b&gt;.png</code></td></tr>");
  expect(text.replaceAll(/<code>.*?<\/code>/g, "")).not.toMatch(/@|#1|evil/);
  expect(text.split(PROOF_MARKER)).toHaveLength(2);
  // An empty line would end the HTML, and the rest of the table would be read as Markdown.
  expect(text.indexOf("\n\n")).toBe(text.indexOf("</table>") + "</table>".length);
});

it("AC3 shows a name that has only invisible characters", () => {
  const text = comment({ results: report(test("\u200b\n", ["AC1"])) });
  expect(rows(text)[0]).toContain("<td>(a name without visible characters)</td>");
});

it.each([
  [undefined, "unknown", "unknown"],
  [{ costUsd: 0, durationMs: 59_000 }, "0 min 59 s", "unknown"],
  [{ costUsd: null, durationMs: 59_000 }, "0 min 59 s", "unknown"],
  [{ costUsd: 0.001, durationMs: 3_600_000 }, "60 min 0 s", "less than $0.01"],
])("AC4 shows the time and cost of %j", (run, time, cost) => {
  expect(comment({ run })).toContain(
    `**Time of the agent:** ${time}. **Estimated cost:** ${cost}.`,
  );
});

it.each([
  ["many tests", 5, 2_000, 30],
  ["long names", 10, 50, 20_000],
  ["many criteria", 250, 20, 500],
  ["more criteria than rows", 5_000, 1, 100],
])(
  "AC5 fits and links to the full files with %s",
  (_name, criterions, tests, length) => {
    const criteria = Array.from({ length: criterions }, (_, i) => ({
      id: `AC${i + 1}`,
      text: "&".repeat(length),
    }));
    const all = criteria.flatMap(({ id }) =>
      Array.from({ length: tests }, (_, i) => test(`${id} ${i} ${"<".repeat(length)}`, [id])),
    );
    const file = "&".repeat(200);
    const skipped = Array.from({ length: 1_000 }, () => ({ file, reason: "too_many" as const }));
    const text = comment({
      criteria,
      results: report(...all),
      screenshots: { saved: [], skipped, complete: false },
      costs: [{ run: 100, attempt: 1, usd: 1, whole: true }],
      records: Array.from({ length: 100 }, (_, i) => ({
        ...{ run: i + 1, attempt: 1, round: 1, job: "implement", status: "ok" },
        ...{ usd: 1, whole: true, ms: 1, proven: 1, criteria: 1 },
        used: usedBy({ runtime: "claude-code", model: "m".repeat(100) }, null),
      })),
    });
    // The newest ones always stay.
    expect(readRecords(text).at(-1)?.run).toBe(100);
    expect(text.length).toBeLessThanOrEqual(65_536);
    expect(rows(text)).toHaveLength(Math.min(criterions, 250));
    expect(text).toMatch(/\d+ more/);
    expect(text).toContain("[All test results](https://github.test/results)");
    expect(text.endsWith(PROOF_MARKER)).toBe(true);
    if (criterions > 250) {
      expect(text).toContain("**4750 more criteria do not fit here:** 0 failed, 0 without proof");
    }
  },
  30_000,
);

it("AC5 fits also when the text is only a little too long for GitHub", () => {
  // Every criterion adds about 1,000 characters, so some of these are just over the limit.
  const sizes = Array.from({ length: 60 }, (_, i) => {
    const criteria = Array.from({ length: i + 30 }, (_, n) => ({
      id: `AC${n + 1}`,
      text: "x".repeat(300),
    }));
    const tests = criteria.flatMap(({ id }) =>
      ["a", "b"].map((name) => test(`${id} ${name.repeat(280)}`, [id])),
    );
    return comment({ criteria, results: report(...tests) }).length;
  });
  expect(Math.max(...sizes)).toBeLessThanOrEqual(65_536);
});

it("AC2 of #17 shows each verdict with its reason next to the status, and what it cost", () => {
  const criteria = ["AC1", "AC2"].map((id) => ({ id, text: "x" }));
  const verdicts = [
    { id: "AC1", verdict: "not_accepted" as const, reason: "@ana the test </td> checks nothing" },
  ];
  const text = comment({ criteria, review: { result: { verdicts }, costUsd: 0.2 } });
  expect(text).toContain("<th>Screenshots</th><th>Review</th></tr>");
  expect(rows(text)).toEqual([
    expect.stringMatching(
      /✅ proven.*<td>❌ not accepted<br><code>@ana the test &lt;\/td&gt; checks nothing<\/code><\/td><\/tr>$/,
    ),
    expect.stringMatching(/<td>👤 needs a person<\/td><\/tr>$/),
  ]);
  expect(text).toContain("It can be wrong too. **Estimated cost:** about $0.20.");
  expect(comment()).not.toContain("Review");
});

it("AC2 of #17 says why a review needs a person", () => {
  const review = { result: { problem: "bad_answer" as const }, costUsd: null };
  expect(comment({ review })).toContain("It needs a person. The reviewer gave no valid answer");
});

it("AC2 of #17 fits in a comment, also with many long reasons", () => {
  const criteria = Array.from({ length: 1_000 }, (_, i) => ({ id: `AC${i + 1}`, text: "&&&&" }));
  const reason = "&".repeat(2_000);
  const verdicts = criteria.map(({ id }) => ({ id, verdict: "not_accepted" as const, reason }));
  const all = criteria.map(({ id }) => test(id.padEnd(100, "<"), [id]));
  const text = comment({
    criteria,
    results: report(...all),
    review: { result: { verdicts }, costUsd: 1 },
  });
  expect(text.length).toBeLessThanOrEqual(65_536);
  expect(text.endsWith(PROOF_MARKER)).toBe(true);
});

it("AC4 AC6 of #288 names the checks that did not go well, and only when there are checks", () => {
  const { report: tests } = report(test("AC1 total", ["AC1"]));
  const passed = { command: "npm run lint", status: "passed" as const };
  const failed = { command: "build <b> @x", status: "failed" as const, message: "secret words" };
  const text = comment({
    results: { report: tests, checks: [passed, failed, { command: "e2e", status: "unfinished" }] },
  });
  expect(text).toContain("The criteria above are only about the tests");
  expect(text).toContain("<li><code>build &lt;b&gt; @x</code>: ❌ failed</li>");
  expect(text).toContain("<li><code>e2e</code>: ⚠️ did not finish");
  expect(text).not.toMatch(/npm run lint|secret words/);
  expect(comment({ results: { report: tests, checks: [passed] } })).toContain(
    "**Checks:** all 1 went well.",
  );
  expect(comment()).not.toContain("Checks");
});

it("AC3 of #361 names each new package with its folder, and only when there are some", () => {
  const { report: tests } = report(test("AC1 total", ["AC1"]));
  const packages = [
    { name: "sharp", version: "^0.35.1", folder: "apps/worker" },
    { name: "@x/<b>", version: "2", folder: "", before: "1" },
  ];
  const text = comment({ results: { report: tests, packages } });
  expect(text).toContain("**New packages in this story.**");
  expect(text).toContain(
    "<li><code>sharp</code> <code>^0.35.1</code> in <code>apps/worker</code></li>",
  );
  expect(text).toContain(
    "<li><code>@x/&lt;b&gt;</code> <code>2</code> in the root of the repo, before <code>1</code></li>",
  );
  expect(comment()).not.toContain("New packages");
});

it("AC3 of #450 names the file and the value of a color that the design does not have", () => {
  const run = { costUsd: 0.4, durationMs: 1_000 };
  const fixed_values = [{ file: "src/<b>.css", value: "#abcdef" }];
  expect(comment({ run: { ...run, fixed_values } })).toContain(
    "<li><code>src/&lt;b&gt;.css</code>: <code>#abcdef</code></li>",
  );
  expect(comment({ run })).not.toContain("design of this app");
});
