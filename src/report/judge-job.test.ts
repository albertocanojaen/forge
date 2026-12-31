import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { judgeJob } from "./judge-job.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-judge-test-"));
  const tests = [{ name: "AC1 x", status: "failed", criteria: ["AC1"] }];
  save("verify", "test-results.json", { report: { passed: 0, failed: 1, skipped: 0, tests } });
  save("work", "run.json", { status: "ok", summary: "SAID", costUsd: 2, durationMs: 1 });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function save(where: string, name: string, value: unknown) {
  mkdirSync(join(folder, where), { recursive: true });
  writeFileSync(join(folder, where, name), JSON.stringify(value));
}
function judge(environment = {}) {
  const output = join(folder, "output");
  rmSync(output, { force: true });
  const env = { FORGE_BUDGET: "10", FORGE_REVIEW: "skipped", ROUND: "", GITHUB_OUTPUT: output };
  const code = judgeJob({ environment: { ...env, ...environment }, folder, log: () => {} });
  const file = join(folder, "round.json");
  return {
    code,
    output: existsSync(output) ? readFileSync(output, "utf8") : undefined,
    round: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined,
  };
}

it("AC1 AC3 gives the next round the findings and the rest of the budget, and no word of the agent", () => {
  const findings = ["This test failed: AC1 x"];
  const first = judge();
  expect(first).toEqual({ code: 0, output: "again=true\n", round: { left: 8, findings } });
  save("before", "round.json", first.round);
  expect(judge({ ROUND: "-2" }).round).toEqual({ left: 6, findings });
});

it("AC3 counts the review, and stops when its cost is not known", () => {
  const review = { result: { problem: "bad_answer" }, costUsd: 3 };
  save("review", "review.json", review);
  expect(judge({ FORGE_REVIEW: "success" }).round.left).toBe(5);
  save("review", "review.json", { ...review, costUsd: null });
  expect(judge({ FORGE_REVIEW: "success" })).toEqual({ code: 0, output: "again=false\n" });
});

it("AC2 goes to a person when a file is missing or not right", () => {
  expect(judge({ ROUND: "-3" }).output).toBe("again=false\n");
  save("verify", "test-results.json", { report: "all good" });
  expect(judge().output).toBe("again=false\n");
  expect(judge({ FORGE_BUDGET: "" }).code).toBe(1);
});

it("AC3 of #231 says when too little money is left for a stronger round", () => {
  save("work", "run.json", { status: "ok", summary: "SAID", costUsd: 6, durationMs: 1 });
  const stronger = { FORGE_STRONGER: "true" };
  expect(judge(stronger)).toEqual({ code: 0, output: "again=false\nshort=true\n" });
  expect(judge({ FORGE_STRONGER: "false" }).output).toBe("again=true\n");
  // Without the file of the round before, nobody knows what is left.
  expect(judge({ ...stronger, ROUND: "-2" }).output).toBe("again=false\n");
});

it("AC1 AC2 of #232 passes the message on, and cleans it again because the file is not trusted", () => {
  const tests = [{ name: "AC1 x", status: "failed", criteria: ["AC1"], message: "a\n::error::b" }];
  save("verify", "test-results.json", { report: { passed: 0, failed: 1, skipped: 0, tests } });
  expect(judge().round.findings).toEqual(["This test failed: AC1 x\nIt said: a\n: :error::b"]);
  const long = [{ ...tests[0], message: "x".repeat(1_001) }];
  save("verify", "test-results.json", {
    report: { passed: 0, failed: 1, skipped: 0, tests: long },
  });
  expect(judge().output).toBe("again=false\n");
});

it("AC1 AC3 of #415 starts a round with Copilot only when it has the credits that it needs", () => {
  const spent = (costUsd: number) => {
    const used = { runtime: "copilot", model: "auto", effort: null, tokens: null };
    save("work", "run.json", { status: "ok", summary: "x", costUsd, durationMs: 1, used });
  };
  spent(0.7);
  expect(judge({ FORGE_BUDGET: "1" }).round.left).toBeCloseTo(0.3);
  spent(0.71);
  expect(judge({ FORGE_BUDGET: "1" }).output).toBe("again=false\n");
  // The review can have two tries, and each one needs as much as the agent.
  save("review", "review.json", { result: { problem: "bad_answer" }, costUsd: 0.1 });
  spent(0.7);
  expect(judge({ FORGE_BUDGET: "2", FORGE_REVIEW: "success" }).round.left).toBeCloseTo(1.2);
  spent(0.71);
  expect(judge({ FORGE_BUDGET: "2", FORGE_REVIEW: "success" }).output).toBe("again=false\n");
});
