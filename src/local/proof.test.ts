import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchCriteria } from "../core/criteria.js";
import { stateOf } from "../core/execution.js";
import type { TestResults } from "../core/test-report.js";
import { PROOF_MARKER, proofComment } from "../report/proof-comment.js";
import { local } from "./command.js";
import { canRun, createProject, run } from "./local.fake.js";
import { localProof, proveCandidate, readEvidence } from "./proof.js";
import { readExecution } from "./record.js";
import { digestOfFile, evidenceFolder } from "./verify.js";

const criteria =
  "- AC1: It adds.\n- AC2: It subtracts.\n- AC3: Nobody tests this.\n- AC4: Skipped.";
const JUNIT = `<testsuite><testcase name="AC1 adds"/><testcase name="AC2 a"/>
<testcase name="AC2 b"><failure message="wrong &lt;b&gt;"/></testcase><testcase name="AC4 x"><skipped/></testcase></testsuite>`;
const PNG = "89504e470d0a1a0a0000000d494844520000000100000001";
const base = {
  "forge.yml": JSON.stringify({ app: { install: "node install.cjs", test: "node tests.cjs" } }),
  "install.cjs": "",
  "tests.cjs": `const fs = require("node:fs");
fs.mkdirSync("reports"); fs.mkdirSync("evidence");
fs.writeFileSync("evidence/AC1-sum.png", Buffer.from("${PNG}", "hex"));
fs.writeFileSync("evidence/AC3.svg", "<svg/>");
fs.writeFileSync("reports/junit.xml", ${JSON.stringify(JUNIT)});
process.exit(1);`,
};

let project: ReturnType<typeof createProject>;
let one: ReturnType<typeof project.candidate>;
beforeEach(() => {
  project = createProject(base);
  one = project.candidate({ "a.txt": "a" }, criteria);
});
afterEach(() => project.remove());

const prove = () =>
  proveCandidate({
    ...{ run, environment: process.env, data: project.data, ...one },
    ...{ log: () => {}, now: () => Date.parse("2026-12-28T10:00:00Z") },
  });
/** Up to the patch, as `forge local preview` leaves it. */
async function reach() {
  const { createRecorder } = await import("./record.js");
  const { enter } = createRecorder(one.workspace, one.execution, () => 0);
  enter("implementing");
  one.execution = enter("candidate");
}

describe.skipIf(!canRun)("after real tests", () => {
  beforeEach(async () => {
    await reach();
    one.execution = (await prove()).execution;
  });

  it("AC1 of #238 says the same as CI about criteria, tests and screenshots", async () => {
    const { file, criteria: found } = localProof(one.workspace, one.execution);
    const { results, screenshots } = readEvidence(one.workspace, one.execution);
    expect(found.map(({ id, status }) => `${id} ${status}`)).toEqual([
      ...["AC1 proven", "AC2 failed", "AC3 no_proof", "AC4 no_proof"],
    ]);
    expect(found).toEqual(matchCriteria(one.workItem.criteria, results, screenshots?.saved ?? []));
    expect(screenshots).toMatchObject({ saved: ["AC1-sum.png"], skipped: [{ file: "AC3.svg" }] });

    const ci = proofComment({
      ...{ criteria: one.workItem.criteria, results, screenshots, run: one.loaded.work },
      ...{ commit: "c".repeat(40), runUrl: "https://ci/run" },
      ...{ resultsUrl: undefined, screenshotsUrl: "https://ci/images" },
    });
    // The part between the two sentences about where it comes from.
    const middle = (text: string) =>
      text.slice(text.indexOf("<table>"), text.indexOf("**Time of the agent:**"));
    expect(middle(readFileSync(file, "utf8"))).toBe(middle(ci));
    expect(middle(ci)).toContain("AC3");
  }, 30_000);

  it("AC2 of #238 shows what it is about, and never looks like CI", async () => {
    const { file, evidence } = localProof(one.workspace, one.execution);
    const text = readFileSync(file, "utf8");
    const { run: id, baseSha } = one.execution;
    for (const part of [
      "**Local evidence, not from CI.**",
      `story 9 of \`o/r\`, local run ${id}`,
      `Base commit: ${baseSha}`,
      `Patch (SHA-256): \`${one.loaded.candidate.patch.sha256}\``,
      `Environment (SHA-256): \`${evidence?.fingerprint}\``,
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("Tested commit");
    expect(text).not.toContain(PROOF_MARKER);
    expect(text.indexOf("Local evidence")).toBeLessThan(text.indexOf("<table>"));

    const lines: string[] = [];
    const code = await local({
      ...{ args: ["show", String(id)], folder: project.repo, environment: process.env, run },
      ...{ data: project.data, log: (line: string) => lines.push(line) },
    });
    const shown = lines.join("\n");
    expect(code).toBe(1);
    expect(shown).toContain("No CI ran on this patch");
    expect(shown).toContain("✅ proven  AC1 It adds.");
    for (const part of [baseSha, evidence?.patch, evidence?.fingerprint]) {
      expect(shown).toContain(part);
    }
    expect(shown).toContain('Not a success. Stage "tests": 1 tests failed.');
  }, 30_000);

  it("AC3 of #238 proves nothing with evidence that is missing or about something else", async () => {
    const folder = evidenceFolder(one.workspace, one.execution);
    const file = join(folder, "evidence.json");
    const evidence = JSON.parse(readFileSync(file, "utf8"));
    const results = readFileSync(join(folder, "test-results.json"), "utf8");
    const { identity } = evidence;
    const put = (value: unknown) => writeFileSync(file, JSON.stringify(value));
    const good: TestResults = JSON.parse(results.replaceAll("failed", "passed"));
    const cases: [reason: RegExp, change: () => void][] = [
      [
        /another run, story or commit/,
        () => put({ ...evidence, identity: { ...identity, run: 1 } }),
      ],
      [
        /another run, story or commit/,
        () => put({ ...evidence, identity: { ...identity, baseSha: "0".repeat(40) } }),
      ],
      [/another patch/, () => put({ ...evidence, patch: "0".repeat(64) })],
      [
        /environment is not the one/,
        () => put({ ...evidence, environment: { ...evidence.environment, node: "20.0.0" } }),
      ],
      [/did not run to their end/, () => put({ ...evidence, version: 2 })],
      [/did not run to their end/, () => rmSync(file)],
      [
        /changed after the tests/,
        () => writeFileSync(join(folder, "test-results.json"), JSON.stringify(good)),
      ],
      [/changed after the tests/, () => rmSync(join(folder, "test-results.json"))],
    ];
    for (const [reason, change] of cases) {
      put(evidence);
      writeFileSync(join(folder, "test-results.json"), results);
      expect(localProof(one.workspace, one.execution).criteria[0]?.status).toBe("proven");
      change();
      const proof = localProof(one.workspace, one.execution);
      expect(proof.criteria.map(({ status }) => status)).toEqual(Array(4).fill("no_proof"));
      expect(proof.failed?.stage).toBe("report");
      expect(readFileSync(proof.file, "utf8")).toMatch(reason);
    }
    // Only the screenshots are unknown when only their list changed.
    put(evidence);
    writeFileSync(join(folder, "test-results.json"), results);
    writeFileSync(join(folder, "screenshots.json"), '{"saved":[],"skipped":[],"complete":true}');
    const proof = localProof(one.workspace, one.execution);
    expect(digestOfFile(join(folder, "screenshots.json"))).not.toBe(evidence.screenshots);
    expect(proof.criteria[0]).toMatchObject({ status: "proven", screenshots: [] });
    expect(readFileSync(proof.file, "utf8")).toContain("**Screenshots:** unknown");
  }, 30_000);
});

describe.skipIf(!canRun)("the command", () => {
  it("runs the tests again after an install that failed, and not after tests that ran", async () => {
    one = project.candidate({ "install.cjs": "process.exit(1)" }, criteria);
    await reach();
    const forge = async (...args: string[]) => {
      const lines: string[] = [];
      const code = await local({
        ...{ args, folder: project.repo, environment: process.env, run, data: project.data },
        log: (line) => lines.push(line),
      });
      return { code, text: lines.join("\n") };
    };
    const id = String(one.execution.run);
    expect((await forge("show", id)).text).toContain(`forge local verify ${id}`);
    const first = await forge("verify", id);
    expect(first).toMatchObject({ code: 1, text: expect.stringContaining('Stage "install"') });
    expect(stateOf(readExecution(one.workspace))).toBe("candidate");
    expect((await forge("verify", id)).text).toContain('Stage "install"');
    expect((await forge("show", "123")).text).toContain("There is no record of this run");
  }, 30_000);
});
