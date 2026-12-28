import { expect, it } from "vitest";
import { PASSED, PNG, runWorkflow } from "./workflow.fake.js";

it("AC1 uploads the screenshots on their own, and report gets only their names", async () => {
  const screenshots = { "AC1-cart.png": PNG, "notes.txt": "eA==" };
  const { errors, uploaded, inReport } = await runWorkflow({ screenshots });
  expect(errors).toEqual([]);
  const files = ["screenshots.json", "test-results.json"];
  expect(uploaded).toEqual({ results: files, screenshots: ["AC1-cart.png"] });
  expect(inReport).toEqual(files);
}, 60_000);

it("AC2 a failed upload of the screenshots does not stop the run", async () => {
  const { errors, results, uploaded, writes } = await runWorkflow({
    screenshots: { "AC1.png": "iVBORw0KGgoAAAANSUhEUg==" },
    refuse: "screenshots",
  });
  expect(errors).toEqual(["verify: Error: upload failed"]);
  expect([...new Set(results)]).toEqual(["success"]);
  expect(uploaded.results).toEqual(["screenshots.json", "test-results.json"]);
  expect(writes).toEqual([
    "POST /repos/o/r/pulls",
    "POST /repos/o/r/issues/41/comments",
    "DELETE /repos/o/r/issues/9/labels/forge%3Ablocked",
  ]);
}, 60_000);

it("AC2 goes on to the report without an upload when there are no screenshots", async () => {
  const { errors, results, uploaded } = await runWorkflow();
  expect(errors).toEqual([]);
  expect([...new Set(results)]).toEqual(["success"]);
  expect(uploaded.screenshots).toBeUndefined();
}, 60_000);

it.each([
  ["AC3 tests fail", PASSED.replace("/>", "><failure/></testcase>"), "1 failed, 0 passed"],
  ["AC4 there is no JUnit file", "", "left no JUnit file"],
  ["AC4 the JUnit file is broken", "<testsuite>", "The JUnit file is broken"],
])(
  "%s and the run still goes on to the report, which says so",
  async (_name, junit, text) => {
    const { errors, results, writes, bodies } = await runWorkflow({ junit });
    expect(errors).toEqual([]);
    expect([...new Set(results)]).toEqual(["success"]);
    const comment = writes.indexOf("POST /repos/o/r/issues/41/comments");
    expect(bodies[comment]).toEqual({ body: expect.stringContaining(text) });
    expect(writes).toContain("DELETE /repos/o/r/issues/9/labels/forge%3Ablocked");
    expect(writes).toHaveLength(3);
  },
  60_000,
);
