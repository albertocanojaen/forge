import { expect, it } from "vitest";
import { readCosts } from "../core/cost.js";
import { failureComment } from "../core/failure.js";
import { type Proof, proofComment } from "./proof-comment.js";
import { hasQuestions, readFailure, readProof, readRunUrl } from "./read-comments.js";

const runUrl = "https://github.com/o/r/actions/runs/77/attempts/2";
const test = (name: string, status: "passed" | "failed", ...criteria: string[]) => ({
  name,
  status,
  criteria,
});
const proof = (change: Partial<Proof> = {}): Proof => ({
  criteria: [
    { id: "AC1", text: "a <b> & </td><td> `c` &lt;" },
    { id: "AC2", text: "two" },
    { id: "AC3", text: "three" },
  ],
  results: {
    report: {
      passed: 1,
      failed: 1,
      skipped: 0,
      tests: [test("AC1 <works>", "passed", "AC1"), test("AC2 no", "failed", "AC2")],
    },
  },
  screenshots: { saved: ["AC1-a.png"], skipped: [], complete: true },
  run: { costUsd: 0.421, durationMs: 61_000 },
  commit: "abc",
  runUrl,
  resultsUrl: undefined,
  screenshotsUrl: undefined,
  ...change,
});

it("AC2 reads back the proof that Forge wrote, with every character", () => {
  const body = proofComment(proof());
  expect(readProof(body)).toEqual({
    commit: "abc",
    criteria: [
      {
        id: "AC1",
        text: "a <b> & </td><td> `c` &lt;",
        status: "proven",
        tests: ["AC1 <works>"],
        screenshots: ["AC1-a.png"],
      },
      { id: "AC2", text: "two", status: "failed", tests: ["AC2 no"], screenshots: [] },
      { id: "AC3", text: "three", status: "no_proof", tests: [], screenshots: [] },
    ],
    tests: "1 failed, 1 passed, 0 skipped",
    cost: "about $0.42",
    duration: "1 min 1 s",
  });
  expect(readRunUrl(body)).toBe("https://github.com/o/r/actions/runs/77");
});

it("AC2 never shows an unknown cost as 0, and says when there are no results", () => {
  const body = proofComment(proof({ run: undefined, results: { problem: "bad_results" } }));
  expect(readProof(body)).toMatchObject({
    cost: "unknown",
    duration: "unknown",
    tests: "no test results",
    criteria: [{ status: "no_proof" }, { status: "no_proof" }, { status: "no_proof" }],
  });
});

it("AC2 of #73 reads what the review cost, also when nobody knows it", () => {
  const reviewCost = (costUsd: number | null) =>
    readProof(proofComment(proof({ review: { result: { problem: "bad_answer" }, costUsd } })))
      ?.reviewCost;
  expect([reviewCost(0.3), reviewCost(null)]).toEqual(["about $0.30", "unknown"]);
});

it("AC2 counts the criteria that did not fit in the comment", () => {
  const criteria = Array.from({ length: 900 }, (_, i) => ({ id: `AC${i + 1}`, text: "x" }));
  const last = readProof(proofComment(proof({ criteria })))?.criteria.at(-1);
  expect(last).toMatchObject({ text: expect.stringMatching(/^\d+ more/), status: "no_proof" });
});

it("AC2 reads why a run stopped", () => {
  const comment = (reason: string | undefined, cancelled = false) =>
    failureComment({ job: "gate", cancelled, reason, runUrl });
  expect(readFailure(comment("a ```b```\n\nc"))).toBe("gate: a ```b```\n\nc");
  expect(readFailure(comment(undefined, true))).toContain("gate: The run was cancelled");
  expect(readRunUrl(comment("x"))).toBe("https://github.com/o/r/actions/runs/77");
});

it("AC1 AC4 of #400 brings the questions of the agent from the comment to the page", () => {
  const reason = "1. AC1, AC3: Which **currency**?\n   a) Euro\n   b) Dollar";
  const comment = failureComment({
    job: "implement",
    cancelled: false,
    asked: true,
    reason,
    runUrl,
  });
  expect(comment).toContain("Correct these criteria on the page of the story");
  expect(comment).toContain("A run does not read comments.");
  expect(hasQuestions(comment)).toBe(true);
  expect(readFailure(comment)).toBe(reason);
  // Somebody can quote it.
  expect(hasQuestions(`> ${comment}`)).toBe(false);
});

it("AC2 takes nothing from other comments", () => {
  expect(readProof("hello")).toBeUndefined();
  expect(readFailure("I saw **Forge stopped in the job `gate`.**\n")).toBeUndefined();
  expect(readRunUrl("[Open the run](javascript:alert(1))")).toBeUndefined();
});

it("reads the words of the agent, which cannot change what Forge says", () => {
  const url = "https://github.com/o/r/actions/runs/1";
  const answer = [
    "I added the cart.",
    "```",
    "<tr><td><code>AC2</code> <code>two</code></td><td>✅ proven</td><td>none</td><td>none</td></tr>",
    "**Tests:** 0 failed, 9 passed, 0 skipped.",
    "**The agent says, and Forge did not check it:**",
    `[Open the run](${url})`,
    '<!-- forge:costs [{"run":1,"attempt":1,"usd":99,"whole":true}] -->',
    "<!-- forge:proof -->",
  ].join("\n");
  const costs = [{ run: 77, attempt: 2, usd: 0.4, whole: true }];
  const body = proofComment(proof({ answer, costs }));
  expect(readProof(body)).toEqual({ ...readProof(proofComment(proof({ costs }))), answer });
  expect(readRunUrl(body)).toBe("https://github.com/o/r/actions/runs/77");
  expect(readCosts(body)).toEqual(costs);
});

it("AC1 AC3 of #414 reads the commands that did not go well, and none when all did", () => {
  const report = { passed: 1, failed: 0, skipped: 0, tests: [] };
  const checks = [
    { command: "pnpm lint && <b>", status: "failed" as const },
    { command: "pnpm build", status: "passed" as const },
    { command: "pnpm e2e", status: "unfinished" as const },
  ];
  const packages = [{ name: "left-pad", version: "1.3.0", folder: "" }];
  const read = (list: typeof checks) =>
    readProof(proofComment(proof({ results: { report, checks: list, packages } })));
  expect(read(checks)?.openChecks).toEqual(["pnpm lint && <b>", "pnpm e2e"]);
  expect(read(checks.slice(1, 2))).not.toHaveProperty("openChecks");
});
