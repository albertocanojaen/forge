import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { parseConfig } from "./core/config.js";

const repo = join(import.meta.dirname, "..");
const workflows = join(repo, ".github/workflows");
const text = z.union([z.string(), z.number(), z.boolean()]).transform(String);
// Strict, so that a key nobody checks, such as `continue-on-error`, fails here.
const jobSchema = z.strictObject({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  "runs-on": z.literal("ubuntu-latest"),
  "timeout-minutes": z.number(),
  permissions: z.record(z.string(), z.string()),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(
    z.strictObject({
      id: z.string().optional(),
      if: z.string().optional(),
      uses: z.string().optional(),
      run: z.string().optional(),
      with: z.record(z.string(), text).default({}),
      env: z.record(z.string(), text).default({}),
    }),
  ),
});
const source = readFileSync(join(workflows, "forge.yml"), "utf8");
const raw: unknown = parse(source);
const workflow = z
  .strictObject({
    name: z.string(),
    on: z.unknown(),
    permissions: z.unknown(),
    concurrency: z.unknown(),
    jobs: z.record(z.string(), jobSchema),
  })
  .parse(raw);
const jobs = Object.entries(workflow.jobs);

it("AC1 starts when the label forge:ready is added, and stops at the first job that fails", () => {
  expect(workflow.on).toEqual({ issues: { types: ["labeled"] } });
  expect(jobs.map(([name, job]) => [name, job.if, job.needs])).toEqual([
    ["build", "github.event.label.name == 'forge:ready'", undefined],
    ["gate", undefined, "build"],
    ["implement", undefined, ["build", "gate"]],
    ["publish", undefined, ["build", "gate", "implement"]],
  ]);
  // Only the upload that explains a failed agent run goes on after a failure.
  const conditions = jobs.flatMap(([name, job]) =>
    job.steps.flatMap((step) => (step.if ? [[name, step.id, step.with.name, step.if]] : [])),
  );
  expect(conditions).toEqual([
    ["implement", "save", "agent-run", expect.stringMatching(/^\$\{\{ !cancelled\(\) \}\}$/)],
  ]);
});

it("AC2 publish puts the work item and Forge over the files of the agent", () => {
  const downloads = (workflow.jobs.publish?.steps ?? []).filter(({ uses }) =>
    uses?.startsWith("actions/download-artifact@"),
  );
  expect(downloads.map((step) => step.with)).toEqual([
    { "artifact-ids": expect.stringContaining(" needs.implement.outputs.artifact ") },
    { "artifact-ids": expect.stringContaining(" needs.gate.outputs.artifact ") },
    {
      "artifact-ids": expect.stringContaining(" needs.build.outputs.artifact "),
      path: expect.stringMatching(/^\$\{\{ runner\.temp \}\}\/forge$/),
    },
  ]);
});

it("AC2 gives each job the permissions and secrets of the table and nothing else", () => {
  expect(workflow.permissions).toEqual({});
  expect(Object.fromEntries(jobs.map(([name, job]) => [name, job.permissions]))).toEqual({
    build: { contents: "read" }, // not in the table: packs Forge, without any secret
    gate: { contents: "read", issues: "write" },
    implement: { contents: "read" },
    publish: { contents: "write", "pull-requests": "write" },
  });
  const key = {
    ANTHROPIC_API_KEY: expect.stringMatching(/^\$\{\{ secrets\.ANTHROPIC_API_KEY \}\}$/),
    FORGE_CHECKOUT: "checkout",
  };
  const token = { GITHUB_TOKEN: expect.stringMatching(/^\$\{\{ github\.token \}\}$/) };
  const cli = (name: string) => `node "$RUNNER_TEMP/forge/dist/cli.js" ${name}`;
  const withEnv = jobs.flatMap(([name, job]) =>
    job.steps.filter(({ env }) => Object.keys(env).length > 0).map((s) => [name, s.run, s.env]),
  );
  expect(withEnv).toEqual([
    ["gate", cli("gate"), token],
    ["implement", cli("implement"), key],
    ["publish", cli("publish"), token],
  ]);
  // So there is no other place that gets one, such as an input of an action.
  expect(source.match(/secrets\b|github\.token|github-token/g)).toEqual([
    ...["github.token", "secrets", "github.token"],
  ]);
});

it("AC2 pins every action by commit and saves no token in a checkout", () => {
  for (const file of readdirSync(workflows)) {
    const uses = readFileSync(join(workflows, file), "utf8").match(/\buses:.*/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/^uses: actions\/[\w-]+@[0-9a-f]{40} # v[\d.]+$/);
  }
  const checkouts = jobs.flatMap(([, job]) =>
    job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@")),
  );
  expect(checkouts.map((step) => step.with["persist-credentials"])).toEqual(["false", "false"]);
});

it("AC2 installs nothing and checks nothing out in a job that can write", () => {
  for (const name of ["gate", "publish"]) {
    const steps = workflow.jobs[name]?.steps ?? [];
    expect(steps.flatMap(({ run }) => run ?? [])).toEqual([
      'tar -xzf "$RUNNER_TEMP/forge/forge.tgz" -C "$RUNNER_TEMP/forge"',
      `node "$RUNNER_TEMP/forge/dist/cli.js" ${name}`,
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

it("AC1 AC3 the steps turn an issue with shell code in it into a draft PR", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-workflow-test-"));
  const at = (...path: string[]) => join(root, ...path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const requests: { url: string; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    request.on("end", () => {
      const post = request.method === "POST";
      requests.push({ url: `${request.method} ${request.url}`, body });
      if (post)
        response
          .writeHead(201)
          .end('{ "number": 41, "head": { "ref": "forge/issue-9", "repo": null } }');
      else if (request.url?.endsWith("/permission")) {
        response.end('{ "permission": "write", "user": { "id": 7 } }');
      } else if (request.url?.includes("/pulls?")) response.end("[]");
      else response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    // The repo that Forge works on.
    git("init", "--quiet", "--initial-branch=main", "work");
    writeFileSync(at("work/a.txt"), "old\n");
    git("-C", "work", "add", "--all");
    git("-C", "work", "commit", "--quiet", "--message", "base");
    git("clone", "--quiet", "--bare", "work", "o/r.git");
    const sha = git("-C", "work", "rev-parse", "HEAD");

    const code = "\"'; touch pwned-1 #' \" `touch pwned-2` $(touch pwned-3)";
    const issue = {
      number: 9,
      title: code,
      body: `## Story\n${code}\n## Acceptance criteria\n- AC1: ${code}`,
    };
    const label = { name: "forge:ready" };
    const event = { action: "labeled", label, issue, sender: { id: 7, login: "ana" } };
    writeFileSync(at("event.json"), JSON.stringify(event));

    // Stand-ins for everything that needs the network or a model.
    mkdirSync(at("bin"));
    const program = (name: string, script: string) => {
      writeFileSync(at("bin", name), `#!${process.execPath}\n${script}`);
      chmodSync(at("bin", name), 0o755);
    };
    for (const name of ["corepack", "pnpm", "npm"]) program(name, "");
    const answer = { type: "result", subtype: "success", is_error: false, result: code };
    program(
      "claude",
      `require("node:fs").writeFileSync("a.txt", "new\\n");
console.log(${JSON.stringify(JSON.stringify({ ...answer, total_cost_usd: 0 }))});`,
    );

    const secrets = { token: "secret-token", key: "secret-key" };
    for (const [name, job] of jobs) {
      const folder = at(name, "workspace");
      const temp = at(name, "temp");
      mkdirSync(folder, { recursive: true });
      mkdirSync(temp);
      const fill = (value: string) =>
        value.replace(/\$\{\{ (.+?) \}\}/g, (_, expression: string) => {
          const from = /^needs\.(\w+)\.outputs\.artifact$/.exec(expression)?.[1];
          if (from) return from;
          if (expression === "runner.temp") return temp;
          if (expression === "github.sha") return sha;
          if (expression === "github.token") return secrets.token;
          if (expression === "secrets.ANTHROPIC_API_KEY") return secrets.key;
          throw new Error(`Unknown expression: ${expression}`);
        });
      for (const step of job.steps) {
        const input = Object.fromEntries(Object.entries(step.with).map(([k, v]) => [k, fill(v)]));
        const target = join(folder, input.path ?? "");
        const action = step.uses?.split("@")[0];
        if (action === "actions/checkout") {
          git("clone", "--quiet", "o/r.git", target);
          if (name === "build") {
            const args = [
              "-p",
              join(repo, "tsconfig.build.json"),
              "--outDir",
              join(folder, "dist"),
            ];
            const tsc = join(repo, "node_modules/typescript/bin/tsc");
            execFileSync(process.execPath, [tsc, ...args], { cwd: repo });
            cpSync(join(repo, "package.json"), join(folder, "package.json"));
            symlinkSync(join(repo, "node_modules"), join(folder, "node_modules"));
          }
        } else if (action === "actions/upload-artifact") {
          for (const file of (input.path ?? "").trim().split("\n")) {
            cpSync(join(folder, file), at("artifacts", name, file));
          }
        } else if (action === "actions/download-artifact") {
          const from = input["artifact-ids"] ?? "";
          cpSync(at("artifacts", from), input.path ?? folder, { recursive: true });
        } else if (step.run) {
          await promisify(execFile)("bash", ["-e", "-c", fill(step.run)], {
            cwd: folder,
            env: {
              GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
              GITHUB_EVENT_PATH: at("event.json"),
              GITHUB_REF_NAME: "main",
              GITHUB_REPOSITORY: "o/r",
              GITHUB_SERVER_URL: `file://${root}`,
              GITHUB_SHA: sha,
              PATH: `${at("bin")}:${process.env.PATH}`,
              RUNNER_TEMP: temp,
              ...Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, fill(v)])),
            },
          });
        }
      }
    }

    expect(git("--git-dir", "o/r.git", "show", "forge/issue-9:a.txt")).toBe("new");
    const posts = requests.filter(({ url }) => url.startsWith("POST"));
    expect(posts.map(({ url }) => url)).toEqual(["POST /repos/o/r/pulls"]);
    expect(JSON.parse(posts[0]?.body ?? "")).toMatchObject({ draft: true, head: "forge/issue-9" });
    const files = readdirSync(root, { recursive: true, encoding: "utf8" });
    expect(files.filter((file) => file.includes("pwned"))).toEqual([]);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

it("the forge.yml of this repo points at files of the demo app", () => {
  const { app } = parseConfig(readFileSync(join(repo, "forge.yml"), "utf8"));
  expect(app.junit).toBe("examples/demo-app/reports/junit.xml");
  expect(app.screenshots).toBe("examples/demo-app/evidence/");
  expect(existsSync(join(repo, "examples/demo-app/playwright.config.ts"))).toBe(true);
});
