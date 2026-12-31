import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseConfig } from "../core/config.js";
import { readCosts, writeCosts } from "../core/cost.js";
import { ExplainedError } from "../core/failure.js";
import { readRecords, usedBy } from "../core/run-record.js";
import { PROOF_MARKER } from "../report/proof-comment.js";
import type { Comment, ReportGitHub } from "./client.js";
import { reportJob } from "./report-job.js";

const RESULTS = "verify/test-results.json";
const HOME = "/home/runner";
const COMMIT = "a".repeat(40);
let folder: string;
let calls: string[];
let comments: Comment[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-report-test-"));
  calls = [];
  comments = [];
  save("event.json", { issue: { number: 8 } });
  mkdirSync(join(folder, "verify"));
  const text = { title: "x", story: "", readFirst: "", outOfScope: "", baseSha: COMMIT };
  save("work-item.json", { issue: 8, ...text, criteria: [{ id: "AC1", text: "The total" }] });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const save = (name: string, value: unknown) =>
  writeFileSync(join(folder, name), JSON.stringify(value));
const run = (status: string, summary: string) => ({ status, summary, costUsd: 0, durationMs: 1 });

async function report(jobs: string, github: Partial<ReportGitHub> = {}, environment = {}) {
  const lines: string[] = [];
  const code = await reportJob({
    environment: {
      FORGE_JOBS: jobs,
      FORGE_COMMIT: COMMIT,
      FORGE_PULL: "41",
      FORGE_RESULTS: "61",
      FORGE_SCREENSHOTS: "62",
      GITHUB_API_URL: "https://api.test",
      GITHUB_EVENT_PATH: join(folder, "event.json"),
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "5",
      GITHUB_SERVER_URL: "https://github.test",
      GITHUB_TOKEN: "secret-token",
      HOME,
      ...environment,
    },
    folder,
    log: (line) => lines.push(line),
    github: {
      comment: async (issue, body) => void calls.push(`comment ${issue} ${body}`),
      listComments: async (issue) => (issue === 41 ? comments : []),
      updateComment: async (id, body) => void calls.push(`update ${id} ${body}`),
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

const GOOD = "build=success verify=success";

it("AC1 AC4 AC5 posts the proof on the pull request after a good run", async () => {
  const tests = [{ name: "AC1 total", status: "passed", criteria: ["AC1"] }];
  save(RESULTS, { report: { passed: 1, failed: 0, skipped: 0, tests } });
  save("verify/screenshots.json", { saved: ["AC1.png"], skipped: [], complete: true });
  save("run.json", { ...run("ok", "done"), costUsd: 1.5, durationMs: 61_000 });
  expect((await report(GOOD)).code).toBe(0);
  expect(calls).toEqual([expect.stringMatching(/^comment 41 <table>\n/), "remove 8 forge:blocked"]);
  expect(calls[0]).toContain("✅ proven</td><td><code>AC1 total</code></td><td><code>AC1.png<");
  expect(calls[0]).toContain("1 min 1 s. **Estimated cost:** about $1.50.");
  expect(calls[0]).toContain(`Tested commit: ${COMMIT}`);
  const actions = "https://github.test/o/r/actions/runs/5";
  expect(calls[0]).toContain(`(${actions}/attempts/1)`);
  expect(calls[0]).toContain(`(${actions}/artifacts/61)`);
  expect(calls[0]).toContain(`(${actions}/artifacts/62)`);
});

it("shows people the last words of the agent, without the values of the environment", async () => {
  save("run.json", run("ok", `I kept the old name. @ana ${HOME} secret-token`));
  expect((await report(GOOD)).code).toBe(0);
  expect(calls[0]).toContain(
    "Forge did not check it:**\n\n```text\nI kept the old name. @ana [HOME] [GITHUB_TOKEN]\n```",
  );
});

it("AC2 updates its own comment and never the comment of somebody else", async () => {
  const bot = "github-actions[bot]";
  comments = [
    { id: 1, author: "ana", body: `Look: ${PROOF_MARKER}` },
    { id: 2, author: undefined, body: PROOF_MARKER },
    { id: 3, author: bot, body: `${PROOF_MARKER} was in a comment` },
  ];
  await report(GOOD);
  expect(calls[0]).toMatch(/^comment 41 /);
  comments.push({ id: 4, author: bot, body: calls[0] ?? "" });
  calls = [];
  expect((await report(GOOD)).code).toBe(0);
  expect(calls).toEqual([expect.stringMatching(/^update 4 <table>/), "remove 8 forge:blocked"]);
});

it("AC2 AC3 of #179 adds up the runs of a story, each attempt once", async () => {
  const author = "github-actions[bot]";
  const onIssue: Comment[] = [];
  const listComments = async (issue: number) => (issue === 8 ? onIssue : comments);
  const costs = () => readCosts(calls[0]?.replace(/^\w+ \d+ /, "") ?? "");
  // The gate stopped the first run, so no agent started.
  save("failure.json", { reason: "No criteria" });
  await report("build=success gate=failure implement=skipped", { listComments });
  expect(costs()).toEqual([{ run: 5, attempt: 1, usd: 0, whole: true }]);
  onIssue.push({ id: 1, author, body: calls[0]?.slice("comment 8 ".length) ?? "" });
  // The agent of the second attempt ended well, and publish failed.
  calls = [];
  save("run.json", { ...run("ok", "done"), costUsd: 1.2345, attempt: 2 });
  const failed = "build=success gate=success implement=success publish=failure";
  await report(failed, { listComments }, { GITHUB_RUN_ATTEMPT: "2" });
  expect(costs()).toEqual([{ run: 5, attempt: 2, usd: 1.2345, whole: true }]);
  onIssue.push({ id: 2, author, body: calls[0]?.slice("comment 8 ".length) ?? "" });
  onIssue.push({
    id: 3,
    author: "eve",
    body: writeCosts([{ run: 9, attempt: 1, usd: 99, whole: true }]),
  });
  // "Re-run failed jobs" takes the work of attempt 2 again, and adds a review.
  calls = [];
  mkdirSync(join(folder, "review"));
  save("review/review.json", { result: { problem: "bad_answer" }, costUsd: 0.5, attempt: 3 });
  await report(GOOD, { listComments }, { GITHUB_RUN_ATTEMPT: "3", FORGE_REVIEW: "success" });
  expect(costs().map(({ attempt, usd }) => [attempt, usd])).toEqual([
    [1, 0],
    [2, 1.2345],
    [3, 0.5],
  ]);
  expect(calls[0]).toContain("**This story so far:** about $1.73 in 3 runs, with the reviews.");
});

it("records who worked in each round and what the tests proved, also from an earlier attempt", async () => {
  const author = "github-actions[bot]";
  const onIssue: Comment[] = [];
  const listComments = async (issue: number) => (issue === 8 ? onIssue : comments);
  const records = () => readRecords(calls[0]?.replace(/^\w+ \d+ /, "") ?? "");
  const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
  const used = usedBy({ runtime: "claude-code", model: "claude-haiku-5-5" }, tokens);
  // The first attempt stopped, and the job of the agent left nothing.
  await report(IMPLEMENT, { listComments });
  const nothing = { used: null, status: null, usd: 0, whole: false, ms: null, proven: null };
  const first = { run: 5, attempt: 1, round: 1, job: "implement", ...nothing, criteria: 1 };
  expect(records()).toEqual([first]);
  onIssue.push({ id: 1, author, body: calls[0]?.slice("comment 8 ".length) ?? "" });

  // In the second one, the first round proved nothing and the next one all.
  calls = [];
  for (const path of ["review", "round-2/verify"])
    mkdirSync(join(folder, path), { recursive: true });
  save("run.json", { ...run("ok", "done"), costUsd: 0.2, attempt: 2, used });
  save(RESULTS, passing);
  save("review/review.json", { result: { problem: "bad_answer" }, costUsd: 0.1, attempt: 2, used });
  save("round-2/run.json", { ...run("ok", "done"), costUsd: 0.3, attempt: 2, used });
  const tests = [{ name: "AC1 total", status: "passed", criteria: ["AC1"] }];
  save(`round-2/${RESULTS}`, { report: { ...passing.report, tests } });
  const later = `implement=success publish=success verify=success review=skipped commit=${COMMIT} pull=41`;
  const environment = { GITHUB_RUN_ATTEMPT: "2", FORGE_REVIEW: "success", FORGE_ROUND_2: later };
  await report(GOOD, { listComments }, environment);
  const second = { run: 5, attempt: 2, used, whole: true };
  const work = { job: "implement", status: "ok", ms: 1, criteria: 1 };
  expect(records()).toEqual([
    first,
    { ...second, ...work, round: 1, usd: 0.2, proven: 0 },
    {
      ...{ ...second, round: 1, job: "review", status: "failed", usd: 0.1 },
      ...{ ms: null, proven: null, criteria: null },
    },
    { ...second, ...work, round: 2, usd: 0.3, proven: 1 },
  ]);
  expect(readCosts(calls[0] ?? "").at(-1)?.usd).toBe(0.6);
});

it("adds what the tests prove when only they run again, and counts the cost once", async () => {
  const onIssue: Comment[] = [];
  const listComments = async (issue: number) => (issue === 8 ? onIssue : comments);
  save("run.json", { ...run("ok", "done"), costUsd: 0.2, attempt: 1 });
  await report("build=success implement=success verify=failure", { listComments });
  const body = calls[0]?.slice("comment 8 ".length) ?? "";
  expect(readRecords(body)).toMatchObject([{ attempt: 1, usd: 0.2, proven: null }]);
  onIssue.push({ id: 1, author: "github-actions[bot]", body });
  calls = [];
  const tests = [{ name: "AC1 total", status: "passed", criteria: ["AC1"] }];
  save(RESULTS, { report: { ...passing.report, tests } });
  await report(GOOD, { listComments }, { GITHUB_RUN_ATTEMPT: "2" });
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ attempt: 1, usd: 0.2, proven: 1 }]);
  expect(readCosts(calls[0] ?? "").map(({ usd }) => usd)).toEqual([0.2, 0]);
});

it("AC2 of #179 says unknown when the agent ran and left nothing", async () => {
  await report("build=success gate=success implement=cancelled");
  expect(calls[0]).toContain("**Estimated cost:** unknown.");
});

const refuse = async () => {
  throw new ExplainedError("GitHub answered 403");
};
it.each<[string, Partial<ReportGitHub>, object, string]>([
  ["GitHub gives no comments", { listComments: refuse }, {}, "GitHub answered 403"],
  ["there is no pull request", {}, { FORGE_PULL: "" }, "before it could say why"],
])(
  "AC2 posts no proof when %s, and says it once on the issue",
  async (_name, github, environment, reason) => {
    expect((await report(GOOD, github, environment)).code).toBe(1);
    expect(calls).toEqual([
      expect.stringMatching(/^comment 8 \*\*Forge stopped in the job `report`/),
      "add 8 forge:blocked",
    ]);
    expect(calls[0]).toContain(reason);
  },
);

it("AC1 posts no proof with the work item of another issue", async () => {
  const text = { title: "x", story: "", readFirst: "", outOfScope: "", baseSha: COMMIT };
  save("work-item.json", { issue: 9, ...text, criteria: [{ id: "AC1", text: "The total" }] });
  expect((await report(GOOD)).code).toBe(1);
  expect(calls).toEqual([expect.stringMatching(/^comment 8 .*`report`/), "add 8 forge:blocked"]);
});

it("AC1 says unknown for files that are broken, and follows no made-up artifact id", async () => {
  save(RESULTS, passing);
  save("verify/screenshots.json", { saved: ["AC1.png"], skipped: [], complete: "@ana" });
  save("run.json", { costUsd: "@ana" });
  expect((await report(GOOD, {}, { FORGE_SCREENSHOTS: "1) @ana" })).code).toBe(0);
  expect(calls[0]).toContain("<td>none</td><td>unknown</td>");
  expect(calls[0]).toContain("**Time of the agent:** unknown. **Estimated cost:** unknown.");
  expect(calls[0]).not.toMatch(/@ana|All screenshots/);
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

it("AC1 AC6 of #400 puts the questions of the agent on the issue, all of them, and no pull request", async () => {
  const text = Array.from({ length: 5 }, (_, i) => `${i + 1}. AC1: ${"word ".repeat(99)}?`);
  save("run.json", run("asked", text.join("\n\n")));
  expect((await report(IMPLEMENT)).code).toBe(0);
  expect(calls).toEqual([
    expect.stringMatching(/^comment 8 \*\*The agent has questions before it writes code\.\*\*\n/),
    "add 8 forge:blocked",
  ]);
  expect(calls[0]?.match(/^\d\. AC1/gm)).toHaveLength(5);
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ status: "asked" }]);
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
  expect((await report(GOOD)).code).toBe(0);
  expect(calls).toEqual([
    expect.stringMatching(/Tests failed[^@]*1 failed, 1 passed, 0 skipped[^@]*\/runs\/5/),
    "remove 8 forge:blocked",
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
  expect((await report(GOOD)).code).toBe(0);
  expect(calls).toEqual([expect.stringContaining(reason), "remove 8 forge:blocked"]);
  expect(calls[0]).not.toMatch(/@ana|✅/);
});

it("AC4 takes no reason from the job that ran the code of the agent", async () => {
  save("failure.json", { reason: "from the agent" });
  save("verify/failure.json", { reason: "from the agent" });
  await report("build=success verify=failure");
  expect(calls[0]).toContain("Forge stopped in the job `verify`");
  expect(calls[0]).not.toContain("from the agent");
});

it("AC6 of #440 and AC3 of #441 record what the agent did not get", async () => {
  save("run.json", { ...run("ok", "done"), costUsd: 0.2, brief: "failed", left_out: ["react"] });
  save(RESULTS, passing);
  await report(GOOD);
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ brief: "failed", left_out: ["react"] }]);
});

it("AC2 of #243 records who chose the setup", async () => {
  save("run.json", { ...run("ok", "done"), costUsd: 0.2 });
  save(RESULTS, passing);
  const text = { title: "x", story: "", readFirst: "", outOfScope: "", baseSha: "0".repeat(40) };
  const criteria = [{ id: "AC1", text: "The total" }];
  const { agent } = parseConfig("");
  save("work-item.json", { issue: 8, ...text, criteria, setup: { agent, by: "forgedev" } });
  await report(GOOD);
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ job: "implement", by: "forgedev" }]);
});

it("AC1 of #253 the proof says that a run was a trial", async () => {
  save("run.json", { ...run("ok", "done"), costUsd: 0.2 });
  save(RESULTS, passing);
  const text = { title: "x", story: "", readFirst: "", outOfScope: "", baseSha: "0".repeat(40) };
  const criteria = [{ id: "AC1", text: "The total" }];
  const { agent } = parseConfig("agent: { model: claude-haiku-5-5, effort: medium }");
  save("work-item.json", { issue: 8, ...text, criteria, setup: { agent, by: "trial" } });
  await report(GOOD);
  expect(calls[0]).toContain(
    "**This was a trial.** The first round had a cheaper setup than usual, <code>claude-haiku-5-5</code> with medium effort",
  );
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ job: "implement", by: "trial" }]);
});

it("AC1 of #252 the proof says what ForgeDev chose by itself, and why", async () => {
  save("run.json", { ...run("ok", "done"), costUsd: 0.2 });
  save(RESULTS, passing);
  const text = { title: "x", story: "", readFirst: "", outOfScope: "", baseSha: "0".repeat(40) };
  const criteria = [{ id: "AC1", text: "The total" }];
  const { agent } = parseConfig("agent: { model: claude-haiku-5-5, effort: medium }");
  const decision = "ForgeDev chose claude-haiku-5-5 with medium effort. It is a small story.";
  const setup = { agent, by: "automatic" };
  save("work-item.json", { issue: 8, ...text, criteria, setup, decision });
  await report(GOOD);
  expect(calls[0]).toContain(`**Setup without a person:** ${decision} \`forgedev.choice\``);
  expect(readRecords(calls[0] ?? "")).toMatchObject([{ job: "implement", by: "automatic" }]);
});
