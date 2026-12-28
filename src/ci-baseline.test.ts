import { expect, it } from "vitest";
import { readProof } from "./report/read-comments.js";
import {
  allJobs,
  inRounds,
  PASSED,
  PNG,
  runWorkflow,
  type Scenario,
  workflow,
} from "./workflow.fake.js";

/** Without what is different in each run: folders, ids of commits, the version of Node and how long something took. */
function stable(text: string): string {
  const seen: string[] = [];
  return text
    .replace(/file:\/\/\/[^\s)]*?forge-workflow-test-\w+/g, "https://github.example")
    .replace(/\b[0-9a-f]{40}\b/g, (id) => {
      if (/^0+$/.test(id)) return id;
      if (!seen.includes(id)) seen.push(id);
      return `<commit ${seen.indexOf(id) + 1}>`;
    })
    .replace(/("node\\?": ?\\?")\d+\.\d+\.\d+/g, "$1<version>")
    .replace(/("(?:durationMs|ms)\\?": ?)\d+/g, "$1<time>")
    .replace(/(\*\*Time of the agent:\*\* )\d+ min \d+ s/g, "$1<time>");
}

const CASES: [name: string, scenario: Scenario, outcomes: string[] | undefined][] = [
  ["success", { alone: true, screenshots: { "AC1-cart.png": PNG } }, ["AC1 proven"]],
  [
    "tests-failed",
    { alone: true, junit: PASSED.replace("/>", "><failure/></testcase>") },
    ["AC1 failed"],
  ],
  [
    "agent-failed",
    { alone: true, programs: { claude: 'console.error("no model"); process.exit(1);' } },
    undefined,
  ],
  [
    "revised",
    {
      ...{ alone: true, config: "review: true\n" },
      programs: { claude: inRounds('fs.writeFileSync("c.txt", "fixed\\n");') },
    },
    ["AC1 proven"],
  ],
];

// What each job leaves for the next one, and what people see at the end. When one of these files
// changes, a local run has to change in the same way: they are what both must agree on.
it.concurrent.for(CASES)(
  "AC1 of #218 the jobs of a run leave the same artifacts and outcomes: %s",
  { timeout: 60_000 },
  async ([name, scenario, outcomes], { expect }) => {
    const { texts, results, writes, bodies } = await runWorkflow(scenario);
    const said = bodies.flatMap((body) =>
      body && typeof body === "object" && "body" in body ? [String(body.body)] : [],
    );
    const proof = said.flatMap((body) => readProof(body) ?? []).at(-1);
    expect(proof?.criteria.map(({ id, status }) => `${id} ${status}`)).toEqual(outcomes);
    const parts = [
      ["results", results.join(" ")],
      ["writes", writes.join("\n")],
      ...Object.entries(texts),
      ...said.map((body, i) => [`comment ${i + 1}`, body]),
    ];
    const text = parts.map(([title, content]) => `=== ${title}\n${content}`).join("\n");
    await expect(stable(`${text}\n`)).toMatchFileSnapshot(`fixtures/ci-baseline/${name}.txt`);
  },
);

const kindOf = (name: string) => name.replace(/\d$/, "");
const KEYS = /secrets\.(\w+)/g;

it("AC2 of #218 no job with an agent can write, in any round", () => {
  const agents = allJobs.filter(([name]) => ["implement", "review"].includes(kindOf(name)));
  expect(agents).toHaveLength(6);
  for (const [, job] of agents) {
    expect(job.permissions).toEqual({ contents: "read" });
    const text = JSON.stringify(job);
    expect(text).not.toMatch(
      /github\.token|(?<!COPILOT_)GITHUB_TOKEN|GH_TOKEN|FORGE_PROJECT_TOKEN/,
    );
    for (const step of job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"))) {
      expect(step.with["persist-credentials"]).toBe("false");
    }
  }
  // The code of the agent runs only here, and then there is nothing to steal.
  const tests = allJobs.filter(([name]) => kindOf(name) === "verify");
  expect(tests).toHaveLength(3);
  for (const [, job] of tests) {
    expect(job.permissions).toEqual({ contents: "read" });
    expect([...JSON.stringify(job).matchAll(KEYS)]).toEqual([]);
  }
});

it("AC2 of #218 no job that can write has or runs the code of the agent", () => {
  const canWrite = allJobs.filter(([, job]) => Object.values(job.permissions).includes("write"));
  expect([...new Set(canWrite.map(([name]) => kindOf(name)))]).toEqual([
    ...["gate", "publish", "report"],
  ]);
  for (const [, job] of canWrite) {
    for (const { uses, run } of job.steps) {
      expect(uses ?? "").not.toMatch(/checkout/);
      if (!run || run.startsWith("job=report")) continue;
      // Only Forge itself, which another job built from its own repo.
      expect(run).toMatch(
        /^(tar -xzf "\$RUNNER_TEMP\/forge\/forge\.tgz" -C "\$RUNNER_TEMP\/forge"|node "\$RUNNER_TEMP\/forge\/dist\/cli\.js" (gate|publish|report|board))$/,
      );
    }
    // No key of a model either.
    expect(JSON.stringify(job)).not.toMatch(/ANTHROPIC|COPILOT_GITHUB|OPENCODE|OPENAI/);
  }
  expect(workflow.permissions).toEqual({});
});
