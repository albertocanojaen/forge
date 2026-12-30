// The runs of the whole workflow are in the files workflow-*.test.ts, so that they run at the same time.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { parseConfig } from "./core/config.js";
import { allJobs, repo, source, workflow, workflows } from "./workflow.fake.js";

/** Without the second and third round, which have the same steps. One test below proves that. */
const jobs = allJobs.filter(([name]) => !/\d$/.test(name));
const caller: unknown = parse(readFileSync(join(workflows, "forge-ready.yml"), "utf8"));
/** Also when the gate gave no agent, so that a run never ends well without one. */
const CLAUDE = ["copilot", "opencode", "codex"]
  .map((name) => `needs.gate.outputs.agent != '${name}'`)
  .join(" && ");
const expression = (text: string) => `\u0024{{ ${text} }}`;
/** `packages` is often skipped, and GitHub would skip all jobs after it without such a condition. */
const after = (name: string, more = "") =>
  expression(`!cancelled() && needs.${name}.result == 'success'${more}`);
/** Artifacts of one run cannot have the same name. */
const named = (name: string) => `${name}${expression("env.ROUND")}`;
/** What report takes of the later rounds, and in which folder. */
const LATER = [2, 3].flatMap((round) => [
  [`implement${round}`, `round-${round}`],
  [`verify${round}`, `round-${round}/verify`],
  [`review${round}`, `round-${round}/review`],
]);
/** The place of an earlier round, only in a later one. */
const BEFORE = ["LAST_WORK", "LAST_ROUND"].map((name) => ({
  "artifact-ids": expression(`env.${name}`),
  path: "before",
}));

it("AC1 starts when the label forge:ready is added, and only report runs after a job that fails", () => {
  expect(caller).toMatchObject({ on: { issues: { types: ["labeled"] } } });
  expect(workflow.on).toEqual({
    workflow_call: {
      // None is required, because a repo has only the one of its agent. Forge stops without it.
      secrets: {
        ANTHROPIC_API_KEY: { description: expect.any(String), required: false },
        COPILOT_GITHUB_TOKEN: { description: expect.any(String), required: false },
        OPENCODE_API_KEY: { description: expect.any(String), required: false },
        OPENAI_API_KEY: { description: expect.any(String), required: false },
        FORGE_PROJECT_TOKEN: { description: expect.any(String), required: false },
      },
    },
  });
  expect(jobs.map(([name, job]) => [name, job.if, job.needs])).toEqual([
    ["build", "github.event.label.name == 'forge:ready'", undefined],
    ["gate", undefined, "build"],
    ["implement", undefined, ["build", "gate"]],
    ["packages", "needs.implement.outputs.packages", ["build", "gate", "implement"]],
    ["publish", after("implement"), ["build", "gate", "implement", "packages"]],
    ["verify", after("publish"), ["build", "gate", "publish"]],
    [
      "review",
      after("verify", " && needs.gate.outputs.review == 'true'"),
      ["build", "gate", "publish", "verify"],
    ],
    [
      "judge",
      expression("!cancelled() && needs.gate.outputs.budget && needs.verify.result == 'success'"),
      ["build", "gate", "implement", "publish", "verify", "review"],
    ],
    [
      "report",
      expression("always() && github.event.label.name == 'forge:ready'"),
      [
        ...["build", "gate", "implement", "publish", "verify", "review", "judge"],
        ...["implement2", "publish2", "verify2", "review2", "judge2"],
        ...["implement3", "publish3", "verify3", "review3"],
      ],
    ],
  ]);
  // Only the uploads that explain a failure and the last way to say it go on after a failure.
  const conditions = jobs.flatMap(([name, job]) =>
    job.steps.flatMap(({ id, uses, if: condition, with: input }) =>
      condition ? [[name, id ?? uses?.split("@")[0], input.name, condition]] : [],
    ),
  );
  const download = "actions/download-artifact";
  const forge = expression("needs.build.outputs.artifact");
  expect(conditions).toEqual([
    ["gate", "explain", "gate-failure", expression("failure()")],
    ["implement", download, undefined, "env.LAST_WORK"],
    ["implement", download, undefined, "env.LAST_ROUND"],
    ["implement", undefined, undefined, CLAUDE],
    ["implement", undefined, undefined, CLAUDE],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'copilot'"],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'copilot'"],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'opencode'"],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'opencode'"],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'codex'"],
    ["implement", undefined, undefined, "needs.gate.outputs.agent == 'codex'"],
    ["implement", "save", named("agent-run"), expression("!cancelled()")],
    ["publish", download, undefined, "env.PACKAGES"],
    ["publish", "explain", named("publish-failure"), expression("failure()")],
    ["review", download, undefined, "env.LAST_ROUND"],
    ["review", download, undefined, "env.SCREENSHOTS"],
    ["review", undefined, undefined, CLAUDE],
    ["review", undefined, undefined, "needs.gate.outputs.agent == 'copilot'"],
    ["review", undefined, undefined, "needs.gate.outputs.agent == 'opencode'"],
    ["review", undefined, undefined, "needs.gate.outputs.agent == 'codex'"],
    ["judge", download, undefined, "env.REVIEW"],
    ["judge", download, undefined, "env.LAST_ROUND"],
    ["judge", "save", named("round"), "steps.judge.outputs.again == 'true'"],
    ["report", download, undefined, expression("needs.gate.outputs.failure")],
    ["report", download, undefined, expression("needs.implement.outputs.artifact")],
    ["report", download, undefined, expression("needs.gate.outputs.artifact")],
    ["report", download, undefined, expression("needs.publish.outputs.failure")],
    ["report", download, undefined, expression("needs.verify.outputs.artifact")],
    ["report", download, undefined, expression("needs.review.outputs.artifact")],
    ...LATER.map(([name]) => [
      ...["report", download, undefined],
      expression(`needs.${name}.outputs.artifact`),
    ]),
    ["report", download, undefined, forge],
    ["report", undefined, undefined, forge],
    ["report", "report", undefined, forge],
    ["report", undefined, undefined, expression("always() && steps.report.outcome != 'skipped'")],
    ["report", undefined, undefined, expression("always() && steps.report.outcome == 'skipped'")],
  ]);
});

it("AC1 AC3 AC4 this repo and the README call the jobs with only the secrets of the jobs and just enough permissions", () => {
  const rank = ["none", "read", "write"];
  const most: Record<string, string> = {};
  for (const [name, access] of jobs.flatMap(([, job]) => Object.entries(job.permissions)))
    if (rank.indexOf(access) > rank.indexOf(most[name] ?? "none")) most[name] = access;
  const call = (uses: unknown) => ({
    name: "Forge",
    on: { issues: { types: ["labeled"] } },
    permissions: {},
    jobs: {
      forge: {
        permissions: most,
        uses,
        secrets: {
          ANTHROPIC_API_KEY: expression("secrets.ANTHROPIC_API_KEY"),
          COPILOT_GITHUB_TOKEN: expression("secrets.COPILOT_GITHUB_TOKEN"),
          OPENCODE_API_KEY: expression("secrets.OPENCODE_API_KEY"),
          OPENAI_API_KEY: expression("secrets.OPENAI_API_KEY"),
          FORGE_PROJECT_TOKEN: expression("secrets.FORGE_PROJECT_TOKEN"),
        },
      },
    },
  });
  expect(caller).toEqual(call("./.github/workflows/forge.yml"));
  const example = /^```yaml\n([\s\S]*?)^```$/m.exec(readFileSync(join(repo, "README.md"), "utf8"));
  const lines = example?.[1] ?? "";
  expect(lines.trimEnd().split("\n").length).toBeLessThanOrEqual(25);
  // A commit, because a branch or a tag can move.
  expect(parse(lines)).toEqual(
    call("albertocanojaen/forge/.github/workflows/forge.yml@FULL_COMMIT_SHA"),
  );
});

it("AC2 builds Forge from the commit of its own workflow, never from the repo that calls", () => {
  const own = {
    repository: expression("job.workflow_repository"),
    commit: expression("job.workflow_sha"),
  };
  const [guard, checkout] = workflow.jobs.build?.steps ?? [];
  expect(checkout?.with).toEqual({
    repository: own.repository,
    ref: own.commit,
    "persist-credentials": "false",
  });
  expect(guard?.env).toEqual({ REPOSITORY: own.repository, COMMIT: own.commit });
  const run = (REPOSITORY: string, COMMIT: string) =>
    spawnSync("bash", ["-e", "-c", guard?.run ?? ""], { env: { REPOSITORY, COMMIT } }).status;
  expect([run("f/forge", "abc"), run("", "abc"), run("f/forge", "")]).toEqual([0, 1, 1]);
  // Every step, because one more command or a cache, which belongs to the repo that calls, could
  // change Forge.
  const steps = workflow.jobs.build?.steps.slice(2) ?? [];
  expect(steps.map((step) => step.run ?? [step.uses?.split("@")[0], step.with])).toEqual([
    ["actions/setup-node", { "node-version": "24", "package-manager-cache": "false" }],
    "corepack enable pnpm",
    "pnpm install --frozen-lockfile",
    "pnpm build",
    "pnpm prune --prod",
    "tar -czf forge.tgz package.json dist node_modules",
    ["actions/upload-artifact", expect.objectContaining({ path: "forge.tgz" })],
  ]);
  // The other jobs check out only the repo that calls, which is the default.
  const others = jobs.filter(([name]) => name !== "build").flatMap(([, job]) => job.steps);
  expect(others.filter((step) => "repository" in step.with)).toEqual([]);
  expect(source.match(/\bjob\.\w+ \}\}/g)).toHaveLength(4);
});

it("AC2 publish puts the work item and Forge over the files of the agent", () => {
  const downloads = (workflow.jobs.publish?.steps ?? []).filter(({ uses }) =>
    uses?.startsWith("actions/download-artifact@"),
  );
  expect(downloads.map((step) => step.with)).toEqual([
    { "artifact-ids": expression("env.WORK") },
    { "artifact-ids": expression("env.PACKAGES") },
    { "artifact-ids": expect.stringContaining(" needs.gate.outputs.artifact ") },
    {
      "artifact-ids": expect.stringContaining(" needs.build.outputs.artifact "),
      path: expect.stringMatching(/^\$\{\{ runner\.temp \}\}\/forge$/),
    },
  ]);
});

it("AC1 verify tests the commit that publish pushed, with the config of the base commit", () => {
  const steps = workflow.jobs.verify?.steps ?? [];
  const inputs = (action: string) =>
    steps.filter(({ uses }) => uses?.startsWith(`${action}@`)).map((step) => step.with);
  const commit = expression("env.COMMIT");
  expect(workflow.jobs.verify?.env).toEqual({
    COMMIT: expression("needs.publish.outputs.commit"),
  });
  expect(inputs("actions/checkout")).toEqual([
    {
      ref: expression("needs.gate.outputs.base_sha"),
      path: "base",
      "persist-credentials": "false",
    },
    { ref: commit, path: "checkout", "persist-credentials": "false" },
  ]);
  expect(workflow.jobs.publish?.outputs).toEqual({
    commit: expression("steps.publish.outputs.commit"),
    pull: expression("steps.publish.outputs.pull"),
    failure: expression("steps.explain.outputs.artifact-id"),
  });
  expect(workflow.jobs.verify?.outputs).toEqual({
    artifact: expression("steps.save.outputs.artifact-id"),
    screenshots: expression("steps.images.outputs.artifact-id"),
  });
  expect(steps.flatMap(({ run }) => run ?? [])).toEqual([
    'tar -xzf "$RUNNER_TEMP/forge/forge.tgz" -C "$RUNNER_TEMP/forge"',
    "corepack enable pnpm",
    'node "$RUNNER_TEMP/forge/dist/cli.js" verify',
  ]);
  expect(inputs("actions/upload-artifact")).toEqual([
    {
      name: named("test-results"),
      path: "test-results.json\nscreenshots.json\n",
      "if-no-files-found": "error",
    },
    { name: named("screenshots"), path: "screenshots", "if-no-files-found": "ignore" },
  ]);
});

it("AC2 every job works from the commit that the gate fixed, and none from the commit of the event", () => {
  expect(workflow.jobs.gate?.outputs).toEqual({
    agent: expression("steps.gate.outputs.agent"),
    artifact: expression("steps.save.outputs.artifact-id"),
    base_branch: expression("steps.gate.outputs.base_branch"),
    base_sha: expression("steps.gate.outputs.base_sha"),
    budget: expression("steps.gate.outputs.budget"),
    // An artifact with a patch of Forge on the base commit, and no other commit.
    earlier: expression("steps.earlier.outputs.artifact-id"),
    failure: expression("steps.explain.outputs.artifact-id"),
    review: expression("steps.gate.outputs.review"),
    stronger: expression("steps.gate.outputs.stronger"),
  });
  const refs = jobs.flatMap(([name, job]) =>
    job.steps.flatMap(({ uses, with: { ref } }) =>
      uses?.startsWith("actions/checkout@") ? [[name, ref]] : [],
    ),
  );
  expect(refs).toEqual([
    ["build", expression("job.workflow_sha")],
    ["implement", expression("needs.gate.outputs.base_sha")],
    ["packages", expression("needs.gate.outputs.base_sha")],
    ["verify", expression("needs.gate.outputs.base_sha")],
    ["verify", expression("env.COMMIT")],
    ["review", expression("needs.gate.outputs.base_sha")],
    ["review", expression("env.COMMIT")],
  ]);
  expect(source).not.toMatch(/github\.(sha|ref)|GITHUB_(SHA|REF)/);
});

it("AC2 goes on after an error only in the upload of the screenshots", () => {
  const steps = jobs.flatMap(([name, job]) =>
    job.steps.flatMap((step) =>
      step["continue-on-error"] ? [[name, step.uses?.split("@")[0], step.with.name]] : [],
    ),
  );
  expect(steps).toEqual([["verify", "actions/upload-artifact", named("screenshots")]]);
  expect(source.match(/continue-on-error/g)).toHaveLength(1);
});

it("AC4 report keeps the files of verify and of the agent away from the files of Forge", () => {
  const downloads = (workflow.jobs.report?.steps ?? []).filter(({ uses }) =>
    uses?.startsWith("actions/download-artifact@"),
  );
  expect(downloads.map((step) => step.with)).toEqual([
    { "artifact-ids": expression("needs.gate.outputs.failure") },
    { "artifact-ids": expression("needs.implement.outputs.artifact") },
    { "artifact-ids": expression("needs.gate.outputs.artifact") },
    { "artifact-ids": expression("needs.publish.outputs.failure") },
    { "artifact-ids": expression("needs.verify.outputs.artifact"), path: "verify" },
    { "artifact-ids": expression("needs.review.outputs.artifact"), path: "review" },
    ...LATER.map(([name, path]) => ({
      "artifact-ids": expression(`needs.${name}.outputs.artifact`),
      path,
    })),
    {
      "artifact-ids": expression("needs.build.outputs.artifact"),
      path: `${expression("runner.temp")}/forge`,
    },
  ]);
});

it("AC2 gives each job the permissions and secrets of the table and nothing else", () => {
  expect(workflow.permissions).toEqual({});
  expect(Object.fromEntries(jobs.map(([name, job]) => [name, job.permissions]))).toEqual({
    build: { contents: "read" }, // not in the table: packs Forge, without any secret
    gate: { contents: "read", issues: "write", "pull-requests": "read" },
    implement: { contents: "read" },
    packages: { contents: "read" },
    publish: { contents: "write", "pull-requests": "write" },
    verify: { contents: "read" },
    review: { contents: "read" },
    judge: { contents: "read" },
    // Seen in a real run: without pull-requests, the proof on the pull request gets a 403.
    report: { issues: "write", "pull-requests": "write" },
  });
  const key = {
    ANTHROPIC_API_KEY: expect.stringMatching(/^\$\{\{ secrets\.ANTHROPIC_API_KEY \}\}$/),
    FORGE_CHECKOUT: "checkout",
  };
  const copilot = {
    COPILOT_GITHUB_TOKEN: expect.stringMatching(/^\$\{\{ secrets\.COPILOT_GITHUB_TOKEN \}\}$/),
    FORGE_CHECKOUT: "checkout",
  };
  const opencode = {
    OPENCODE_API_KEY: expression("secrets.OPENCODE_API_KEY"),
    FORGE_CHECKOUT: "checkout",
  };
  const codex = {
    OPENAI_API_KEY: expression("secrets.OPENAI_API_KEY"),
    FORGE_CHECKOUT: "checkout",
  };
  const token = { GITHUB_TOKEN: expect.stringMatching(/^\$\{\{ github\.token \}\}$/) };
  const board = { FORGE_PROJECT_TOKEN: expression("secrets.FORGE_PROJECT_TOKEN") };
  const cli = (name: string) => `node "$RUNNER_TEMP/forge/dist/cli.js" ${name}`;
  const results = ["build", "gate", "implement", "publish", "verify"]
    .map((name) => `${name}=${expression(`needs.${name}.result`)}`)
    .join(" ");
  const fallback = {
    FORGE_JOBS: results,
    GH_TOKEN: expression("github.token"),
    ISSUE: expression("github.event.issue.number"),
  };
  const checkouts = {
    FORGE_BASE: "base",
    FORGE_CHECKOUT: "checkout",
    FORGE_COMMIT: expression("env.COMMIT"),
  };
  const keyOf = (agent: string, name: string) =>
    expression(`needs.gate.outputs.agent == '${agent}' && secrets.${name} || ''`);
  const reviewer = {
    ANTHROPIC_API_KEY: keyOf("claude-code", "ANTHROPIC_API_KEY"),
    COPILOT_GITHUB_TOKEN: keyOf("copilot", "COPILOT_GITHUB_TOKEN"),
    OPENCODE_API_KEY: keyOf("opencode", "OPENCODE_API_KEY"),
    OPENAI_API_KEY: keyOf("codex", "OPENAI_API_KEY"),
    FORGE_BASE: "base",
    FORGE_CHECKOUT: "checkout",
  };
  const base = {
    FORGE_BASE_BRANCH: expression("needs.gate.outputs.base_branch"),
    FORGE_BASE_SHA: expression("needs.gate.outputs.base_sha"),
  };
  const proof = {
    FORGE_COMMIT: expression("needs.publish.outputs.commit"),
    FORGE_PULL: expression("needs.publish.outputs.pull"),
    FORGE_REVIEW: expression("needs.review.result"),
    FORGE_SHORT: expression("needs.judge.outputs.short || needs.judge2.outputs.short"),
    FORGE_RESULTS: expression("needs.verify.outputs.artifact"),
    FORGE_SCREENSHOTS: expression("needs.verify.outputs.screenshots"),
    ...Object.fromEntries(
      [2, 3].map((round) => [
        `FORGE_ROUND_${round}`,
        [
          ...["implement", "publish", "verify", "review"].map(
            (name) => `${name}=${expression(`needs.${name}${round}.result`)}`,
          ),
          `commit=${expression(`needs.publish${round}.outputs.commit`)}`,
          `pull=${expression(`needs.publish${round}.outputs.pull`)}`,
          `results=${expression(`needs.verify${round}.outputs.artifact`)}`,
          `screenshots=${expression(`needs.verify${round}.outputs.screenshots`)}`,
        ].join(" "),
      ]),
    ),
  };
  const withEnv = jobs.flatMap(([name, job]) =>
    job.steps.filter(({ env }) => Object.keys(env).length > 0).map((s) => [name, s.run, s.env]),
  );
  const own = {
    REPOSITORY: expression("job.workflow_repository"),
    COMMIT: expression("job.workflow_sha"),
  };
  expect(withEnv).toEqual([
    ["build", expect.stringMatching(/^if \[ -z /), own],
    ["gate", cli("gate"), token],
    ["gate", cli("board"), board],
    ["implement", cli("implement"), key],
    ["implement", cli("implement"), copilot],
    ["implement", cli("implement"), opencode],
    ["implement", cli("implement"), codex],
    ["packages", cli("packages"), { FORGE_CHECKOUT: "checkout" }],
    ["publish", cli("publish"), { ...base, ...token }],
    ["verify", cli("verify"), checkouts],
    ["review", cli("review"), reviewer],
    [
      "judge",
      cli("judge"),
      {
        FORGE_BUDGET: expression("needs.gate.outputs.budget"),
        FORGE_STRONGER: expression("needs.gate.outputs.stronger"),
      },
    ],
    ["report", cli("report"), { FORGE_JOBS: results, ...proof, ...token }],
    [
      "report",
      cli("board"),
      {
        FORGE_JOBS: `${results} report=${expression("steps.report.outputs.stopped && 'failure' || steps.report.outcome")}`,
        ...board,
      },
    ],
    ["report", expect.stringMatching(/^job=report\n/), fallback],
  ]);
  // So there is no other place that gets one, such as an input of an action. The first one is the
  // list of secrets that the caller can give.
  expect(source.match(/secrets\b|github\.token|github-token/g)).toEqual([
    ...[
      "secrets",
      "github.token",
      "secrets",
      "secrets",
      "secrets",
      "secrets",
      "secrets",
      "github.token",
      "secrets",
      "secrets",
      "secrets",
      "secrets",
      "github.token",
      "secrets",
      "github.token",
    ],
  ]);
});

it("AC2 pins every action by commit and saves no token in a checkout", () => {
  for (const file of readdirSync(workflows)) {
    const uses = readFileSync(join(workflows, file), "utf8").match(/\buses:.*/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    if (file === "forge-ready.yml") {
      expect(uses).toEqual(["uses: ./.github/workflows/forge.yml"]); // the same commit
      continue;
    }
    // Its own files are pinned with it.
    const others = uses.filter((use) => !use.startsWith("uses: ./.github/workflows/"));
    for (const use of others) expect(use).toMatch(/^uses: actions\/[\w-]+@[0-9a-f]{40} # v[\d.]+$/);
  }
  const checkouts = jobs.flatMap(([, job]) =>
    job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@")),
  );
  expect(checkouts.map((step) => step.with["persist-credentials"])).toEqual(Array(7).fill("false"));
});

const LAST_WAY = [
  "job=report",
  "for item in $FORGE_JOBS; do",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: this is shell, not a template
  '  if [ "${item#*=}" != success ]; then job="${item%%=*}"; break; fi',
  "done",
  'run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT"',
  'gh api --silent "repos/$GITHUB_REPOSITORY/issues/$ISSUE/comments" -f "body=**Forge stopped in the job \\`$job\\`.**',
  "",
  "**Reason:** The job failed or was cancelled, and Forge could not read why.",
  "",
  "**Next step:** Read the log of \\`$job\\` in the run, then remove the label \\`forge:ready\\` from this issue and add it again.",
  "",
  '[Open the run]($run)"',
  'gh api --silent "repos/$GITHUB_REPOSITORY/issues/$ISSUE/labels" -f "labels[]=forge:blocked"',
  "",
];

it("AC2 installs nothing and checks nothing out in a job that can write", () => {
  for (const name of ["gate", "publish", "report"]) {
    const steps = workflow.jobs[name]?.steps ?? [];
    const runs = steps.flatMap(({ run }) => run ?? []);
    // The last way to say it uses only the shell and the GitHub CLI of the runner.
    if (name === "report") expect(runs.pop()?.split("\n")).toEqual(LAST_WAY);
    expect(runs).toEqual([
      'tar -xzf "$RUNNER_TEMP/forge/forge.tgz" -C "$RUNNER_TEMP/forge"',
      `node "$RUNNER_TEMP/forge/dist/cli.js" ${name}`,
      ...(name === "publish" ? [] : ['node "$RUNNER_TEMP/forge/dist/cli.js" board']),
    ]);
    expect(steps.some(({ uses }) => uses?.includes("checkout"))).toBe(false);
  }
});

it("AC3 puts no expression in a script and never uses the text of the issue", () => {
  for (const [, job] of jobs) {
    for (const { run } of job.steps) expect(run ?? "").not.toContain("${{");
  }
  expect([...new Set(source.match(/github\.event[\w.]*/g))].sort()).toEqual([
    "github.event.issue.number",
    "github.event.label.name",
  ]);
  expect(source).not.toMatch(/toJSON|github\s*\[|GITHUB_ENV|GITHUB_PATH|GITHUB_OUTPUT/i);
});

it("AC4 lets a second run on the same issue wait, and other labels do not replace it", () => {
  expect(workflow.concurrency).toEqual({
    group: expect.stringMatching(
      /^forge-\$\{\{ github\.event\.issue\.number \}\}-\$\{\{ github\.event\.label\.name \}\}$/,
    ),
    "cancel-in-progress": false,
  });
});

it("AC5 installs only the chosen agent, at one exact version", () => {
  const steps = workflow.jobs.implement?.steps ?? [];
  const installs = steps.filter(({ run }) => run?.startsWith("npm "));
  expect(installs.map((step) => [step.if, step.run])).toEqual([
    [
      CLAUDE,
      expect.stringMatching(/^npm install --global @anthropic-ai\/claude-code@\d+\.\d+\.\d+$/),
    ],
    [
      "needs.gate.outputs.agent == 'copilot'",
      expect.stringMatching(/^npm install --global @github\/copilot@\d+\.\d+\.\d+$/),
    ],
    [
      "needs.gate.outputs.agent == 'opencode'",
      expect.stringMatching(/^npm install --global @opencode\/cli@\d+\.\d+\.\d+$/),
    ],
    [
      "needs.gate.outputs.agent == 'codex'",
      expect.stringMatching(/^npm install --global @openai\/codex@\d+\.\d+\.\d+$/),
    ],
  ]);
  expect(workflow.jobs.gate?.outputs?.agent).toBe(expression("steps.gate.outputs.agent"));
});

it("AC1 AC4 of #17 the review gets nothing of the first agent, and its install steps are the same", () => {
  const steps = workflow.jobs.review?.steps ?? [];
  const downloads = steps.filter(({ uses }) => uses?.startsWith("actions/download-artifact@"));
  expect(downloads.map((step) => step.with)).toEqual([
    { "artifact-ids": expression("needs.gate.outputs.artifact") },
    ...BEFORE.slice(1), // only the money that is left
    { "artifact-ids": expression("env.RESULTS"), path: "verify" },
    { "artifact-ids": expression("env.SCREENSHOTS"), path: "screenshots" },
    {
      "artifact-ids": expression("needs.build.outputs.artifact"),
      path: `${expression("runner.temp")}/forge`,
    },
  ]);
  const installs = (name: string) =>
    workflow.jobs[name]?.steps.filter(({ run }) => run?.startsWith("npm "));
  expect(installs("review")).toHaveLength(4);
  expect(installs("review")).toEqual(installs("implement"));
  expect(steps.flatMap(({ run }) => (run?.startsWith("npm ") ? [] : (run ?? [])))).toEqual([
    'tar -xzf "$RUNNER_TEMP/forge/forge.tgz" -C "$RUNNER_TEMP/forge"',
    'node "$RUNNER_TEMP/forge/dist/cli.js" review',
  ]);
});

it("AC1 AC3 of #18 gives the later rounds the same steps, permissions and limits of time as the first one", () => {
  const status = (name: string) => `needs.${name}.result == 'success'`;
  for (const [round, last] of [
    ["2", ""],
    ["3", "2"],
  ]) {
    const conditions = {
      implement: `needs.judge${last}.outputs.again == 'true'`,
      packages: `${status(`implement${round}`)} && needs.implement${round}.outputs.packages`,
      publish: status(`implement${round}`),
      verify: status(`publish${round}`),
      review: `${status(`verify${round}`)} && needs.gate.outputs.review == 'true'`,
      ...(round === "2" && { judge: status("verify2") }),
    };
    for (const [name, condition] of Object.entries(conditions)) {
      const first = workflow.jobs[name];
      const later = workflow.jobs[`${name}${round}`];
      // Without "!cancelled()", GitHub would skip it after a review that was skipped.
      expect(later?.if).toBe(expression(`!cancelled() && ${condition}`));
      expect(later?.env.ROUND).toBe(`-${round}`);
      // Without the reason of a failure, because then the proof is about the round before it.
      expect(first?.outputs).toMatchObject(later?.outputs ?? {});
      for (const key of ["steps", "permissions", "timeout-minutes"] as const) {
        expect(later?.[key]).toEqual(first?.[key]);
      }
      // GitHub knows only the outputs of the jobs that are named here.
      const used = JSON.stringify(later).matchAll(/needs\.(\w+)\./g);
      expect(later?.needs).toEqual(expect.arrayContaining([...used].map(([, need]) => need)));
    }
  }
  expect(allJobs).toHaveLength(20);
});

it("the forge.yml of this repo points at files of the demo app", () => {
  const { app } = parseConfig(readFileSync(join(repo, "forge.yml"), "utf8"));
  expect(app.junit).toBe("examples/demo-app/reports/junit.xml");
  expect(app.screenshots).toBe("examples/demo-app/evidence/");
  expect(existsSync(join(repo, "examples/demo-app/playwright.config.ts"))).toBe(true);
});
