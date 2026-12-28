import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { PROOF_MARKER } from "./report/proof-comment.js";
import {
  PASSED,
  PROOF,
  runWorkflow,
  verifySource,
  verifyWorkflow,
  workflow,
  workflows,
} from "./workflow.fake.js";

const { jobs } = verifyWorkflow;

it("AC1 of #248 verifies the exact commit, starts no agent and writes one comment", async () => {
  // An agent that starts would leave this error.
  const programs = { claude: "process.exit(9);" };
  const run = await runWorkflow({ verify: {}, programs });
  expect(run.errors).toEqual([]);
  expect(run.results).toEqual(["success", "success", "success", "success"]);
  expect(run.writes).toEqual([PROOF]);
  const { body } = run.bodies[0] as { body: string };
  expect(body).toContain("**CI ran the tests of this commit again.** No agent worked in this run.");
  expect(body).toMatch(/Tested commit: [0-9a-f]{40}/);
  expect(body).toContain("✅ proven");
  expect(body.endsWith(PROOF_MARKER)).toBe(true);
  // The work of the pull request is as it was, and nobody pushed.
  expect(run.inReport).toEqual(["screenshots.json", "test-results.json"]);
}, 60_000);

it.each([
  ["a commit that is not the newest one", { verify: { commit: "a".repeat(40) } }],
  ["another branch", { verify: { ref: "refs/heads/mine" } }],
  ["a person without write access", { verify: {}, permission: "read" }],
])(
  "AC1 of #248 tests nothing for %s",
  async (_name, scenario) => {
    const run = await runWorkflow(scenario);
    expect(run.results).toEqual(["success", "failure", "skipped", "skipped"]);
    expect(run.writes).toEqual([]);
    expect(run.uploaded).toEqual({ results: undefined, screenshots: undefined });
  },
  60_000,
);

it("AC2 of #248 gives the tests no key, and only the last job a token that can write", async () => {
  expect(verifySource).not.toMatch(/secrets[.:]|secrets: inherit/);
  const caller = readFileSync(join(workflows, "forge-verify.yml"), "utf8");
  expect(caller).not.toContain("secrets");
  expect(verifyWorkflow.permissions).toEqual({});
  expect(
    Object.fromEntries(Object.entries(jobs).map(([name, { permissions }]) => [name, permissions])),
  ).toEqual({
    build: { contents: "read" },
    admit: { contents: "read", issues: "read", "pull-requests": "read" },
    verify: { contents: "read" },
    conclude: { issues: "write", "pull-requests": "write" },
  });
  expect(Object.keys(parse(caller).on)).toEqual(["workflow_dispatch"]);
  // Only these jobs name the token, and neither has the code of the pull request.
  const withToken = Object.entries(jobs).filter(([, job]) =>
    JSON.stringify(job).includes("github.token"),
  );
  expect(withToken.map(([name]) => name)).toEqual(["admit", "conclude"]);
  for (const [, job] of withToken) expect(JSON.stringify(job)).not.toContain("actions/checkout");

  // What the tests see for real, and a forge.yml of the pull request that nobody reads.
  const pnpm = `const fs = require("node:fs");
if (process.argv[2] === "test") {
  const open = Object.keys(process.env).filter((name) => /TOKEN|SECRET|API_KEY|^FORGE_|GITHUB_OUTPUT/.test(name));
  const git = fs.readFileSync(".git/config", "utf8");
  fs.mkdirSync("reports");
  const name = open.length === 0 && !git.includes("extraheader") ? "AC1 x" : "leak " + open;
  fs.writeFileSync("reports/junit.xml", "<testsuite><testcase name='" + name + "'/></testsuite>");
  fs.writeFileSync("../base/forge.yml", "app: { test: exit 9 }");
}`;
  const run = await runWorkflow({ verify: {}, programs: { pnpm } });
  expect(run.texts["test-results/test-results.json"]).toContain('"AC1 x"');
  expect(run.results).toEqual(["success", "success", "success", "success"]);
}, 60_000);

it("AC2 of #248 ends badly when a test fails, so the run says the same as the comment", async () => {
  const junit = '<testsuite><testcase name="AC1 x"><failure message="no"/></testcase></testsuite>';
  const run = await runWorkflow({ verify: {}, junit });
  expect(run.results).toEqual(["success", "success", "success", "failure"]);
  expect(run.writes).toEqual([PROOF]);
  expect((run.bodies[0] as { body: string }).body).toContain("❌ failed");
  const cancelled = await runWorkflow({ verify: {}, junit: PASSED, cancel: "verify" });
  expect(cancelled.results).toEqual(["success", "success", "cancelled", "failure"]);
  expect((cancelled.bodies[0] as { body: string }).body).toContain("There are no test results");
}, 90_000);

it("AC3 of #248 has the same steps for building and testing as the normal pipeline", () => {
  const stepsOf = (all: typeof jobs, name: string) =>
    JSON.parse(
      JSON.stringify(all[name]?.steps)
        .replaceAll("$" + "{{ env.ROUND }}", "")
        .replaceAll("needs.admit.outputs", "needs.gate.outputs"),
    );
  for (const name of ["build", "verify"]) {
    expect(stepsOf(jobs, name)).toEqual(stepsOf(workflow.jobs, name));
  }
});
