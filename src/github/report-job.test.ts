import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ReportGitHub } from "./client.js";
import { reportJob } from "./report-job.js";

const RESULTS = "verify/test-results.json";
const HOME = "/home/runner";
let folder: string;
let calls: string[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-report-test-"));
  calls = [];
  save("event.json", { issue: { number: 8 } });
  mkdirSync(join(folder, "verify"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const save = (name: string, value: unknown) =>
  writeFileSync(join(folder, name), JSON.stringify(value));
const run = (status: string, summary: string) => ({ status, summary, costUsd: 0, durationMs: 1 });

async function report(jobs: string, github: Partial<ReportGitHub> = {}) {
  const lines: string[] = [];
  const code = await reportJob({
    environment: {
      FORGE_JOBS: jobs,
      GITHUB_API_URL: "https://api.test",
      GITHUB_EVENT_PATH: join(folder, "event.json"),
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "5",
      GITHUB_SERVER_URL: "https://github.test",
      GITHUB_TOKEN: "secret-token",
      HOME,
    },
    folder,
    log: (line) => lines.push(line),
    github: {
      comment: async (issue, body) => void calls.push(`comment ${issue} ${body}`),
      addLabel: async (issue, label) => void calls.push(`add ${issue} ${label}`),
      removeLabel: async (issue, label) => void calls.push(`remove ${issue} ${label}`),
      ...github,
    },
  });
  return { code, log: lines.join("\n") };
}
const IMPLEMENT = "build=success gate=success implement=failure publish=skipped";

const test = (status: string, name = "x") => ({ name, status, criteria: [] });
const passing = { report: { passed: 1, failed: 0, skipped: 0, tests: [test("passed")] } };

it("AC3 only removes the label after a good run", async () => {
  save("verify/test-results.json", passing);
  expect((await report("build=success gate=success")).code).toBe(0);
  expect(calls).toEqual(["remove 8 forge:blocked"]);
});

it("AC2 takes the words of the agent without the values of the environment", async () => {
  save("run.json", run("no_changes", `It is there already. @ana ${HOME} secret-token`));
  expect((await report(IMPLEMENT)).code).toBe(0);
  expect(calls).toEqual([
    expect.stringContaining(
      "The agent changed nothing. It said:\n\nIt is there already. @ana [HOME] [GITHUB_TOKEN]\n```",
    ),
    "add 8 forge:blocked",
  ]);
});

it.each([
  ["no file", undefined],
  ["a file with another shape", { summary: "from the agent" }],
  ["a run that ended well", run("ok", "from the agent")],
])("AC1 explains a failure with %s", async (_name, file) => {
  if (file) save("run.json", file);
  save("failure.json", { reason: "from the agent" });
  expect((await report(IMPLEMENT)).code).toBe(0);
  expect(calls[0]).toContain("The job stopped before it could say why");
  expect(calls[0]).not.toContain("from the agent");
});

it("AC1 still adds the label when the comment fails, and fails itself", async () => {
  const comment = async () => {
    throw new Error("GitHub answered 500");
  };
  const { code, log } = await report("build=success gate=cancelled", { comment });
  expect(code).toBe(1);
  expect(log).toContain("GitHub answered 500");
  expect(calls).toEqual(["add 8 forge:blocked"]);
});

it("AC3 says that tests failed, and that is not a failure of Forge", async () => {
  const tests = [test("failed", "@ana"), test("passed")];
  save("verify/test-results.json", { report: { passed: 1, failed: 1, skipped: 0, tests } });
  expect((await report("build=success verify=success")).code).toBe(0);
  expect(calls).toEqual([
    "remove 8 forge:blocked",
    expect.stringMatching(/Tests failed[^@]*1 failed, 1 passed, 0 skipped[^@]*\/runs\/5/),
  ]);
});

const lie = { report: { ...passing.report, tests: [test("failed")] } };
it.each<[string, () => void, string]>([
  ["there was no JUnit file", () => save(RESULTS, { problem: "no_junit" }), "left no JUnit file"],
  ["the JUnit file was broken", () => save(RESULTS, { problem: "bad_junit" }), "is broken"],
  ["the results are missing", () => {}, "missing or not valid"],
  ["the counts are wrong", () => save(RESULTS, lie), "missing or not valid"],
  ["the problem is made up", () => save(RESULTS, { problem: "@ana" }), "missing or not valid"],
  ["the results are too large", () => save(RESULTS, "x".repeat(5_000_000)), "missing or not valid"],
  [
    "the results are a link",
    () => {
      save("good.json", passing);
      symlinkSync("../good.json", join(folder, RESULTS));
    },
    "missing or not valid",
  ],
  [
    "every test was skipped",
    () => save(RESULTS, { report: { passed: 0, failed: 0, skipped: 1, tests: [test("skipped")] } }),
    "No test passed",
  ],
])("AC4 never says passed when %s", async (_name, prepare, reason) => {
  prepare();
  expect((await report("build=success verify=success")).code).toBe(0);
  expect(calls).toEqual(["remove 8 forge:blocked", expect.stringContaining(reason)]);
  expect(calls[1]).not.toContain("@ana");
});

it("AC4 takes no reason from the job that ran the code of the agent", async () => {
  save("failure.json", { reason: "from the agent" });
  save("verify/failure.json", { reason: "from the agent" });
  await report("build=success verify=failure");
  expect(calls[0]).toContain("Forge stopped in the job `verify`");
  expect(calls[0]).not.toContain("from the agent");
});
