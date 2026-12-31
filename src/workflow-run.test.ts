import { expect, it } from "vitest";
import { z } from "zod";
import { PROOF_MARKER } from "./report/proof-comment.js";
import { PNG, runWorkflow } from "./workflow.fake.js";

it("AC1 AC3 a good run turns an issue with shell code into a draft PR and clears the label", async () => {
  const { errors, writes, bodies, text } = await runWorkflow();
  expect(errors).toEqual([]);
  expect(text).toBe("new");
  expect(writes).toEqual([
    "POST /repos/o/r/pulls",
    "POST /repos/o/r/issues/41/comments",
    "DELETE /repos/o/r/issues/9/labels/forge%3Ablocked",
  ]);
  expect(bodies[0]).toMatchObject({ draft: true, head: "forge/issue-9" });
}, 60_000);

it("AC2 AC5 AC6 a good run with Copilot gives it only its token and says what its credits cost", async () => {
  const copilot = `const fs = require("node:fs");
const { env, argv } = process;
if (argv[2] === "skill") {
  console.log("[]");
  process.exit(env.COPILOT_GITHUB_TOKEN ? 1 : 0);
}
if (env.COPILOT_GITHUB_TOKEN !== "secret-copilot" || env.ANTHROPIC_API_KEY) process.exit(1);
fs.writeFileSync("a.txt", "new\\n");
const usage = argv.find((arg) => arg.startsWith("--usage-output-file=")).split("=")[1];
fs.writeFileSync(usage, '{"totalNanoAiu":5000000000}');
console.log("Done.");`;
  const npm = `if (!process.argv.at(-1).startsWith("@github/copilot@")) process.exit(1);`;
  const { errors, writes, bodies, text } = await runWorkflow({
    config: "agent: { runtime: copilot }\n",
    programs: { copilot, npm, claude: "process.exit(1);" },
  });
  expect(errors).toEqual([]);
  expect(text).toBe("new");
  expect(writes).toContain("POST /repos/o/r/pulls");
  expect(JSON.stringify(bodies)).toContain("**Estimated cost:** about $0.05.");
}, 60_000);

it("AC1 AC2 of #415 lets Copilot correct what a command of the project found, with what is left", async () => {
  const copilot = `const fs = require("node:fs");
const { argv } = process;
if (argv[2] === "skill") {
  console.log("[]");
  process.exit();
}
const flag = (name) => argv.find((arg) => arg.startsWith("--" + name + "=")).split("=")[1];
const prompt = fs.readFileSync(0, "utf8");
const again = prompt.includes("This command failed");
if (flag("max-ai-credits") !== (again ? "95" : "100")) process.exit(1);
fs.writeFileSync("a.txt", "new\\n");
fs.writeFileSync("b.txt", again ? "sorted\\n" : "mixed\\n");
fs.writeFileSync(flag("usage-output-file"), '{"totalNanoAiu":5000000000}');
console.log("Done.");`;
  const lint = `grep -q sorted b.txt || { echo "src/a.ts:1:1 is not sorted"; exit 1; }`;
  const { errors, bodies, files } = await runWorkflow({
    config: `agent: { runtime: copilot, max_credits: 100 }\napp: { checks: [${JSON.stringify(lint)}] }\n`,
    programs: { copilot, npm: "", claude: "process.exit(1);" },
    alone: true,
  });
  expect(errors).toEqual([]);
  expect(files).toContain("b.txt");
  const proof = JSON.stringify(bodies);
  expect(proof).toContain("**Checks:** all 1 went well.");
  expect(proof).toContain("about $0.10");
}, 60_000);

it("AC1 AC2 of #17 puts the verdict of the second agent in the proof, and goes on without one", async () => {
  // The first run changes a file. The second one has no checkout, and gives verdicts if it sees all
  // but the words of the first one, which are only for people.
  const script = (review: string) => `const fs = require("node:fs");
let result = "SAID-BY-THE-FIRST-AGENT";
if (fs.existsSync("a.txt")) fs.writeFileSync("a.txt", "new\\n");
else ${review}
const end = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1 };
console.log(JSON.stringify({ ...end, result }));`;
  const good = `if (![0, ...fs.readdirSync(".", { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => one.parentPath + "/" + one.name)].some((one) => fs.readFileSync(one, "utf8").includes("SAID-BY")) && fs.readFileSync("changes.diff", "utf8").includes("+new") && fs.readdirSync("screenshots")[0] === "AC1-1.png")
  result = JSON.stringify({ verdicts: [{ id: "AC1", verdict: "not_accepted", reason: "It checks <b>nothing</b>" }] });`;
  const run = (claude: string) =>
    runWorkflow({
      // Two answers use up the money, so there is one round.
      config: "review: true\nagent: { max_usd: 0.1 }\n",
      programs: { claude },
      screenshots: { "AC1.png": PNG },
    });
  const [done, bad] = await Promise.all([run(script(good)), run(script("process.exit(1);"))]);
  for (const { errors, writes } of [done, bad]) {
    expect(errors).toEqual([]);
    expect(writes).toContain("DELETE /repos/o/r/issues/9/labels/forge%3Ablocked");
  }
  const proof = JSON.stringify(done.bodies);
  expect(proof).toContain(
    "❌ not accepted<br><code>It checks &lt;b&gt;nothing&lt;/b&gt;</code></td>",
  );
  expect(proof).toContain("SAID-BY-THE-FIRST-AGENT");
  expect(JSON.stringify(bad.bodies)).toContain("👤 needs a person");
}, 60_000);

it("AC1 AC2 a run from another branch uses one commit of it in every job, also when it moves", async () => {
  const claude = `const fs = require("node:fs");
if (fs.readFileSync("AGENTS.md", "utf8") !== "rules of staging\\n") process.exit(1);
fs.writeFileSync("a.txt", "new\\n");
console.log('{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0}');`;
  const { errors, writes, bodies, text, agentsFile } = await runWorkflow({
    config: "base_branch: staging\napp: { test: exit 9 }\n",
    staging: "app: { test: pnpm test }\n",
    programs: { claude },
  });
  expect(errors).toEqual([]);
  expect([text, agentsFile]).toEqual(["new", "rules of staging"]);
  expect(writes[0]).toBe("POST /repos/o/r/pulls");
  expect(bodies[0]).toMatchObject({ base: "staging", body: expect.stringContaining("by hand") });
  // Only the tests of the fixed commit pass.
  expect(JSON.stringify(bodies[1])).toContain("0 failed, 1 passed");
}, 60_000);

it("goes on from the earlier work after a message, and keeps the commits of people", async () => {
  const claude = `const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
if (fs.readFileSync("a.txt", "utf8") !== "first\\n" || fs.existsSync("person.txt")) process.exit(1);
if (!prompt.includes("Make it new") || !prompt.includes("Your earlier work")) process.exit(1);
fs.writeFileSync("a.txt", "new\\n");
console.log('{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0,"result":"It is new now."}');`;
  const { errors, writes, bodies, text, files } = await runWorkflow({
    message: "Make it new.",
    programs: { claude },
  });
  expect(errors).toEqual([]);
  expect(text).toBe("new");
  expect(files).toEqual(["a.txt", "person.txt"]);
  expect(writes).toEqual([
    "POST /repos/o/r/issues/41/comments",
    "DELETE /repos/o/r/issues/9/labels/forge%3Ablocked",
  ]);
  expect(JSON.stringify(bodies[0])).toContain("It is new now.");
}, 60_000);

it("AC1 AC2 AC4 AC5 updates the proof of an earlier run on the pull request", async () => {
  const user = { login: "github-actions[bot]" };
  const { errors, writes, bodies } = await runWorkflow({
    comments: [{ id: 5, user, body: `old\n\n${PROOF_MARKER}` }],
    screenshots: { "AC1-cart.png": PNG },
  });
  expect(errors).toEqual([]);
  expect(writes).toEqual([
    "POST /repos/o/r/pulls",
    "PATCH /repos/o/r/issues/comments/5",
    "DELETE /repos/o/r/issues/9/labels/forge%3Ablocked",
  ]);
  const { body } = z.object({ body: z.string() }).parse(bodies[1]);
  expect(body).toMatch(/^<table>\n/);
  expect(body).toContain(
    "<td>✅ proven</td><td><code>AC1 x</code></td><td><code>AC1-cart.png</code></td>",
  );
  expect(body).toMatch(/\*\*Time of the agent:\*\* 0 min \d+ s\. \*\*Estimated cost:\*\* unknown/);
  expect(body).toMatch(/\[All test results\]\([^)]*\/runs\/77\/artifacts\/\d+\)/);
  expect(body).toMatch(/\[All screenshots\]\([^)]*\/runs\/77\/artifacts\/\d+\)/);
}, 60_000);
