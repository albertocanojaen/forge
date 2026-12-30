import { expect, it } from "vitest";
import { inRounds, PROOF, runWorkflow, type Scenario } from "./workflow.fake.js";

it.each<[string, string, Scenario, string[], number]>([
  [
    "the second round solves it",
    'fs.writeFileSync("c.txt", "fixed\\n");',
    {},
    ["result of round 2.", "cost about $0.40.", "✅ accepted"],
    11,
  ],
  [
    "AC2 nothing solves it in three rounds",
    'fs.appendFileSync("c.txt", "try\\n");',
    {},
    ["result of round 3.", "cost about $0.60.", "still open", "did not accept AC1"],
    15,
  ],
  [
    "AC3 the money ends after the first round",
    'fs.appendFileSync("c.txt", "try\\n");',
    { config: "review: true\nagent: { max_usd: 0.105 }\n" },
    ["❌ not accepted", "Tested commit"],
    6,
  ],
  [
    "the agent crashes in the second round",
    "process.exit(1);",
    {},
    ["result of round 1. Round 2 stopped", "cost at least $0.20.", "still open"],
    7,
  ],
])(
  "AC1 of #18 posts one proof when %s",
  async (_name, next, scenario, texts, ran) => {
    const { writes, bodies, results } = await runWorkflow({
      config: "review: true\n",
      programs: { claude: inRounds(next) },
      alone: true,
      ...scenario,
    });
    expect(writes).toEqual([
      "POST /repos/o/r/pulls",
      PROOF,
      "DELETE /repos/o/r/issues/9/labels/forge%3Ablocked",
    ]);
    const proof = JSON.stringify(bodies[1]);
    for (const text of texts) expect(proof).toContain(text);
    expect(results.filter((result) => result === "success").length).toBeGreaterThanOrEqual(ran);
  },
  60_000,
);

it("AC1 AC2 of #231 works on what is open with the stronger model, and only then", async () => {
  const run = (first: string) =>
    runWorkflow({
      config: "review: true\nagent: { model: small }\nlater_rounds: { model: big, effort: high }\n",
      programs: {
        claude: inRounds('fs.writeFileSync("c.txt", "fixed\\n");').replace(
          "const end =",
          `const args = process.argv.join(" ");
const isLater = !fs.existsSync("changes.diff") && prompt.includes("<findings-data>");
if (args.includes("--model big --effort high") !== isLater) process.exit(1);
${first}
const end =`,
        ),
      },
      alone: true,
    });
  const [hard, easy] = await Promise.all([
    run(""),
    run('if (!fs.existsSync("changes.diff")) fs.writeFileSync("c.txt", "fixed\\n");'),
  ]);
  const proof = JSON.stringify(hard.bodies);
  for (const text of ["result of round 2.", "✅ accepted"]) expect(proof).toContain(text);
  expect(JSON.stringify(easy.bodies)).toContain("✅ accepted");
  expect(JSON.stringify(easy.bodies)).not.toContain("Rounds:");
}, 60_000);

it("AC3 of #231 says in the proof why no stronger round started", async () => {
  const { bodies } = await runWorkflow({
    // The first round costs $0.20 of $0.30.
    config: "review: true\nagent: { max_usd: 0.15 }\nlater_rounds: { model: big }\n",
    programs: { claude: inRounds("process.exit(1);") },
    alone: true,
  });
  const proof = JSON.stringify(bodies[1]);
  for (const text of ["❌ not accepted", "**No stronger round:**"]) expect(proof).toContain(text);
  expect(proof).not.toContain("Rounds:");
}, 60_000);

it("AC2 of #18 posts no old proof when the tests of a later round stop", async () => {
  const { writes, bodies } = await runWorkflow({
    config: "review: true\n",
    programs: { claude: inRounds('fs.writeFileSync("c.txt", "fixed\\n");') },
    alone: true,
    cancel: "verify2",
  });
  expect(writes).not.toContain(PROOF);
  expect(JSON.stringify(bodies)).toContain("Forge stopped in the job `verify2`");
  expect(bodies).toContainEqual({ labels: ["forge:blocked"] });
}, 60_000);

it("AC1 AC2 AC3 of #361 publishes a new package with its lockfile, and names it in the proof", async () => {
  const files = (version: string) => `{ "dependencies": { "sharp": "${version}" } }`;
  const answer = { type: "result", subtype: "success", is_error: false, result: "sharp resizes" };
  const { bodies, results, errors } = await runWorkflow({
    config: "review: false\n",
    alone: true,
    programs: {
      claude: `const fs = require("node:fs");
fs.writeFileSync("a.txt", "new\\n");
fs.writeFileSync("package.json", ${JSON.stringify(files("latest"))});
console.log(${JSON.stringify(JSON.stringify({ ...answer, total_cost_usd: 0 }))});`,
      npm: `if (process.argv[2] === "view") console.log('"0.35.1"');`,
    },
  });
  expect(errors).toEqual([]);
  // build, gate, implement, packages, publish and verify. The review was not asked for.
  expect(results.slice(0, 6)).toEqual(Array(6).fill("success"));
  const proof = JSON.stringify(bodies[1]);
  expect(proof).toContain("<code>sharp</code> <code>0.35.1</code> in the root of the repo");
  expect(proof).toContain("sharp resizes");
}, 60_000);
