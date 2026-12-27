import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

const workflows = join(import.meta.dirname, "../.github/workflows");
const source = readFileSync(join(workflows, "agent-isolation.yml"), "utf8");
const jobSchema = z.strictObject({
  needs: z.string().optional(),
  if: z.string().optional(),
  "runs-on": z.literal("ubuntu-latest"),
  "timeout-minutes": z.number(),
  permissions: z.unknown(),
  outputs: z.unknown().optional(),
  steps: z.array(
    z.strictObject({
      id: z.string().optional(),
      uses: z.string().optional(),
      run: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
      env: z.record(z.string(), z.string()).optional(),
    }),
  ),
});
const workflow = z
  .strictObject({
    name: z.string(),
    on: z.unknown(),
    permissions: z.unknown(),
    concurrency: z.unknown(),
    jobs: z.strictObject({
      version: jobSchema,
      "real-agent": jobSchema,
      "real-copilot": jobSchema,
      "real-opencode": jobSchema,
      "real-codex": jobSchema,
    }),
  })
  .parse(parse(source));
const {
  version,
  "real-agent": realAgent,
  "real-copilot": realCopilot,
  "real-opencode": realOpenCode,
  "real-codex": realCodex,
} = workflow.jobs;
const expression = (code: string) => `\u0024{{ ${code} }}`;

it("AC4 runs only on pull requests, can only read, and gives each key only to its test", () => {
  expect(workflow.on).toEqual({
    pull_request: {
      paths: [
        ".github/workflows/forge.yml",
        ...["opencode", "codex", "file-tools"].map((name) => `src/agent/${name}.ts`),
      ],
    },
  });
  expect(workflow.permissions).toEqual({});
  for (const job of [version, realAgent, realCopilot, realOpenCode, realCodex]) {
    expect(job.permissions).toEqual({ contents: "read" });
    const checkouts = job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
    expect(checkouts.map((step) => step.with?.["persist-credentials"])).toEqual([false]);
  }
  expect(version.outputs).toEqual({
    changed: expression("steps.compare.outputs.changed"),
    copilot: expression("steps.compare.outputs.copilot"),
  });
  expect([realAgent.needs, realAgent.if]).toEqual([
    "version",
    "needs.version.outputs.changed != ''",
  ]);
  // AC3 of #17: the version that judges a criterion is tried too.
  const paid = ["isolation", "review-job"].map((name) => ({
    run: `pnpm test src/agent/${name}.test.ts`,
    env: { ANTHROPIC_API_KEY: expression("secrets.ANTHROPIC_API_KEY"), FORGE_PAID_TEST: "1" },
  }));
  expect(realAgent.steps.slice(-2)).toEqual(paid);
  expect([realCopilot.needs, realCopilot.if]).toEqual([
    "version",
    "needs.version.outputs.copilot != ''",
  ]);
  expect(realCopilot.steps.at(-1)).toEqual({
    run: "pnpm test src/agent/isolation.test.ts",
    env: {
      COPILOT_GITHUB_TOKEN: expression("secrets.COPILOT_GITHUB_TOKEN"),
      FORGE_PAID_TEST: "1",
      FORGE_PAID_AGENT: "copilot",
    },
  });
  const installs = [realAgent, realCopilot].flatMap(({ steps }) =>
    steps.filter(({ run }) => run?.startsWith("npm ")).map(({ run, env }) => [run, env]),
  );
  expect(installs).toEqual([
    [
      'npm install --global "@anthropic-ai/claude-code@$VERSION"',
      { VERSION: expression("needs.version.outputs.changed") },
    ],
    [
      'npm install --global "@github/copilot@$VERSION"',
      { VERSION: expression("needs.version.outputs.copilot") },
    ],
  ]);
  expect(source.match(/secrets\b|github\.token/g)).toEqual(["secrets", "secrets", "secrets"]);
});

it.each([
  ["AC3 of #67", "opencode", realOpenCode, /^@opencode\/cli@\d+\.\d+\.\d+\n$/],
  ["AC1 of #25", "codex", realCodex, /^@openai\/codex@\d+\.\d+\.\d+\n$/],
])("%s runs the real %s for free, at the version of forge.yml", (_id, name, job, version) => {
  expect([job.needs, job.if]).toEqual([undefined, undefined]);
  const [install, test] = job.steps.slice(-2);
  expect(test).toEqual({
    run: `pnpm test src/agent/${name}.test.ts`,
    env: { [`FORGE_REAL_${name.toUpperCase()}`]: "1" },
  });
  const script = install?.run?.replace("npm install --global", "echo") ?? "";
  const cwd = join(workflows, "../..");
  expect(execFileSync("bash", ["-c", script], { cwd, encoding: "utf8" })).toMatch(version);
});

const PIN = "      - run: npm install --global @anthropic-ai/claude-code";
const COPILOT = "        run: npm install --global @github/copilot";
it.each([
  ["runs for a new version", `${PIN}@2.1.1`, `${PIN}@2.1.2`, 0, "changed=2.1.2\n"],
  ["does not run for another change", `${PIN}@2.1.1`, `# x\n${PIN}@2.1.1`, 0, ""],
  ["does not run when the base has no forge.yml", undefined, `${PIN}@2.1.1`, 0, ""],
  ["fails for a version that can move", `${PIN}@2.1.1`, `${PIN}@latest`, 1, ""],
  ["fails when the version is gone", `${PIN}@2.1.1`, PIN, 1, ""],
  [
    "runs only for the agent with a new version",
    `${PIN}@2.1.1\n${COPILOT}@1.0.1`,
    `${PIN}@2.1.1\n${COPILOT}@1.0.2`,
    0,
    "copilot=1.0.2\n",
  ],
  [
    "runs for both agents",
    `${PIN}@2.1.1\n${COPILOT}@1.0.1`,
    `${PIN}@2.1.2\n${COPILOT}@1.0.2`,
    0,
    "changed=2.1.2\ncopilot=1.0.2\n",
  ],
  ["fails for a Copilot that can move", `${COPILOT}@1.0.1`, `${COPILOT}@latest`, 1, ""],
])("AC4 %s", (_name, before, after, status, output) => {
  const root = mkdtempSync(join(tmpdir(), "forge-isolation-workflow-test-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
    git("init", "--quiet");
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    for (const content of [before, after]) {
      if (content) writeFileSync(join(root, ".github/workflows/forge.yml"), `${content}\n`);
      git("add", "--all");
      git("commit", "--quiet", "--allow-empty", "--message", "x");
    }
    const outputFile = join(root, "output");
    writeFileSync(outputFile, "");
    const script = version.steps.find(({ id }) => id === "compare")?.run ?? "exit 9";
    const env = { ...process.env, GITHUB_OUTPUT: outputFile };
    const result = spawnSync("bash", ["-e", "-c", script], { cwd: root, env });
    expect(result.status).toBe(status);
    expect(readFileSync(outputFile, "utf8")).toBe(output);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
