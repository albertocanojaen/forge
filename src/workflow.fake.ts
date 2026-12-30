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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { addMessage } from "./core/messages.js";

export const repo = join(import.meta.dirname, "..");
export const workflows = join(repo, ".github/workflows");
const text = z.union([z.string(), z.number(), z.boolean()]).transform(String);
// Strict, so that a key nobody checks, such as `shell`, fails here.
const jobSchema = z.strictObject({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  "runs-on": z.literal("ubuntu-latest"),
  "timeout-minutes": z.number(),
  permissions: z.record(z.string(), z.string()),
  outputs: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), text).default({}),
  steps: z.array(
    z.strictObject({
      id: z.string().optional(),
      if: z.string().optional(),
      uses: z.string().optional(),
      run: z.string().optional(),
      "continue-on-error": z.literal(true).optional(),
      with: z.record(z.string(), text).default({}),
      env: z.record(z.string(), text).default({}),
    }),
  ),
});
export const source = readFileSync(join(workflows, "forge.yml"), "utf8");
const workflowSchema = z.strictObject({
  name: z.string(),
  on: z.unknown(),
  permissions: z.unknown(),
  concurrency: z.unknown(),
  jobs: z.record(z.string(), jobSchema),
});
export const workflow = workflowSchema.parse(parse(source));
export const allJobs = Object.entries(workflow.jobs);
/** The one that only verifies. */
export const verifySource = readFileSync(join(workflows, "verify.yml"), "utf8");
export const verifyWorkflow = workflowSchema.parse(parse(verifySource));
export const OWN_HEAD = { ref: "forge/issue-9", repo: { full_name: "o/r" } };

export type Scenario = {
  /** The `forge.yml` of the default branch. */
  config?: string;
  /** The `forge.yml` of a branch `staging`, which changes after the gate. */
  staging?: string;
  /** Scripts that replace the stand-ins for programs. */
  programs?: Record<string, string>;
  permission?: string;
  /** A job that is cancelled before its first step. */
  cancel?: string;
  /** What `pnpm test` leaves as the JUnit file; "" for no file. */
  junit?: string;
  /** The files that it leaves in the folder for screenshots, with their bytes in base64. */
  screenshots?: Record<string, string>;
  /** The comments that the pull request has already. */
  comments?: object[];
  /** The open pull requests of the branch of the issue. */
  pulls?: object[];
  /** An artifact that is gone when a job wants it. */
  lose?: string;
  /** An artifact that cannot be uploaded. */
  refuse?: string;
  /** Nobody pushes to the branch during the run. */
  alone?: boolean;
  /** Runs the workflow that only verifies, on work that is on an open pull request already. */
  verify?: {
    /** Another commit than the newest one. */
    commit?: string;
    ref?: string;
  };
  /** What a person wants after an earlier run, whose work is on an open pull request. */
  message?: string;
};

export const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1").toString("base64");
export const PASSED = '<testsuite><testcase name="AC1 x"/></testsuite>';

/** Runs the steps of every job like GitHub does, and gives what reached GitHub. */
export async function runWorkflow(scenario: Scenario = {}) {
  const {
    config,
    staging,
    programs = {},
    permission = "write",
    cancel,
    junit = PASSED,
    screenshots = {},
    comments = [],
    pulls = [],
    lose,
    refuse,
    alone,
    message,
    verify,
  } = scenario;
  const root = mkdtempSync(join(tmpdir(), "forge-workflow-test-"));
  const at = (...path: string[]) => join(root, ...path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const requests: { url: string; body: string }[] = [];
  const opened: object[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    request.on("end", () => {
      const post = request.method === "POST";
      if (request.url?.endsWith("/pulls") && post) {
        const { base } = JSON.parse(body);
        opened.push({ number: 41, base: { ref: base }, head: OWN_HEAD });
      }
      requests.push({ url: `${request.method} ${request.url}`, body });
      const main = () => git("--git-dir", "o/r.git", "rev-parse", "main");
      const commit = (sha: string) => ({ type: "commit", sha });
      if (verify && request.url?.endsWith("/pulls/41")) {
        const sha = git("--git-dir", "o/r.git", "rev-parse", "forge/issue-9");
        const head = { ...OWN_HEAD, sha };
        response.end(JSON.stringify({ state: "open", body: "", base: { ref: "main" }, head }));
      } else if (verify && request.url?.endsWith("/issues/9")) {
        response.end(JSON.stringify(JSON.parse(readFileSync(at("event.json"), "utf8")).issue));
      } else if (verify && request.url?.endsWith("/git/ref/heads/main")) {
        response.end(JSON.stringify({ ref: "refs/heads/main", object: commit(main()) }));
      } else if (post)
        response
          .writeHead(request.url?.endsWith("/labels") ? 200 : 201)
          .end('{ "number": 41, "head": { "ref": "forge/issue-9", "repo": null } }');
      else if (request.url?.endsWith("/permission")) {
        response.end(JSON.stringify({ permission, user: { id: 7 } }));
      } else if (config && request.url?.includes("/contents/forge.yml?ref=")) {
        const ref = request.url.split("=")[1];
        response.end(git("--git-dir", "o/r.git", "show", `${ref}:forge.yml`));
      } else if (request.url?.includes("/contents/?ref=")) response.end("[]");
      else if (staging && request.url?.endsWith("/git/ref/heads/staging")) {
        const sha = git("--git-dir", "o/r.git", "rev-parse", "staging");
        response.end(
          JSON.stringify({ ref: "refs/heads/staging", object: { type: "commit", sha } }),
        );
      } else if (request.url?.includes("/pulls?"))
        response.end(JSON.stringify([...pulls, ...opened]));
      else if (request.method === "GET" && request.url?.includes("/issues/9/comments?"))
        response.end("[]");
      else if (request.url?.includes("/issues/41/comments?"))
        response.end(JSON.stringify(comments));
      else if (request.method === "PATCH") response.end("{}");
      else response.writeHead(request.method === "DELETE" ? 200 : 404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    // The repo that Forge works on.
    git("init", "--quiet", "--initial-branch=main", "work");
    writeFileSync(at("work/a.txt"), "old\n");
    const commit = (files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) writeFileSync(at("work", name), text);
      git("-C", "work", "add", "--all");
      git("-C", "work", "commit", "--quiet", "--message", "base");
      return git("-C", "work", "rev-parse", "HEAD");
    };
    const sha = commit(config ? { "forge.yml": config } : {});
    if (staging) {
      git("-C", "work", "checkout", "--quiet", "-b", "staging");
      commit({ "forge.yml": staging, "AGENTS.md": "rules of staging\n" });
    }
    git("clone", "--quiet", "--bare", "work", "o/r.git");
    if (message || verify) {
      const { name, email } = {
        name: "github-actions[bot]",
        email: "41898282+github-actions[bot]@users.noreply.github.com",
      };
      git("clone", "--quiet", "o/r.git", "earlier");
      writeFileSync(at("earlier/a.txt"), verify ? "new\n" : "first\n");
      const who = ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
      git(...who, "-C", "earlier", "commit", "--quiet", "--all", "-m", "x\n\nForge-Issue: 9");
      writeFileSync(at("earlier/person.txt"), "mine\n");
      git("-C", "earlier", "add", "--all");
      git("-C", "earlier", "commit", "--quiet", "--message", "by a person");
      git("-C", "earlier", "push", "--quiet", "origin", "HEAD:refs/heads/forge/issue-9");
      opened.push({ number: 41, base: { ref: "main" }, head: OWN_HEAD });
    }
    // The repo of Forge, which is another one.
    git("init", "--quiet", "--initial-branch=main", "forge");
    git("-C", "forge", "commit", "--quiet", "--allow-empty", "--message", "forge");
    git("clone", "--quiet", "--bare", "forge", "f/forge.git");
    const forgeSha = git("-C", "forge", "rev-parse", "HEAD");

    const code = "\"'; touch pwned-1 #' \" `touch pwned-2` $(touch pwned-3)";
    const issue = {
      number: 9,
      title: code,
      body: `## Story\n${code}\n## Acceptance criteria\n- AC1: ${code}`,
    };
    if (message) issue.body = addMessage(issue, message, new Date());
    const label = { name: "forge:ready" };
    const event = {
      ...(verify
        ? {
            inputs: {
              pull: "41",
              commit: verify.commit ?? git("--git-dir", "o/r.git", "rev-parse", "forge/issue-9"),
            },
            repository: { default_branch: "main" },
          }
        : { action: "labeled", label }),
      ...{ issue, sender: { id: 7, login: "ana" } },
    };
    writeFileSync(at("event.json"), JSON.stringify(event));

    // Stand-ins for everything that needs the network or a model.
    mkdirSync(at("bin"));
    const program = (name: string, script: string) => {
      writeFileSync(at("bin", name), `#!${process.execPath}\n${script}`);
      chmodSync(at("bin", name), 0o755);
    };
    for (const name of ["corepack", "npm"]) program(name, "");
    // The tests see the change of the agent, and not what somebody pushed after it.
    program(
      "pnpm",
      `const fs = require("node:fs");
if (process.argv[2] === "test") {
  if (fs.readFileSync("a.txt", "utf8") !== "new\\n") process.exit(1);
  fs.mkdirSync("reports");
  const junit = ${JSON.stringify(junit)};
  if (junit) fs.writeFileSync("reports/junit.xml", junit);
  for (const [name, bytes] of Object.entries(${JSON.stringify(screenshots)})) {
    fs.mkdirSync("evidence", { recursive: true });
    fs.writeFileSync("evidence/" + name, bytes, "base64");
  }
  if (junit.includes("<failure")) process.exit(1);
}`,
    );
    const answer = { type: "result", subtype: "success", is_error: false, result: code };
    program(
      "claude",
      `require("node:fs").writeFileSync("a.txt", "new\\n");
console.log(${JSON.stringify(JSON.stringify({ ...answer, total_cost_usd: 0 }))});`,
    );

    // The real one takes the address of GitHub from the runner.
    program(
      "gh",
      `const [, , api, , path, , field] = process.argv;
const [, name, value] = /^(\\w+)(?:\\[\\])?=(.*)$/s.exec(field);
const body = JSON.stringify({ [name]: field.includes("[]=") ? [value] : value });
if (api !== "api" || !process.env.GH_TOKEN) process.exit(1);
fetch(process.env.GITHUB_API_URL + "/" + path, { method: "POST", body });`,
    );
    for (const [name, script] of Object.entries(programs)) program(name, script);

    const needs: Record<string, { result: string; outputs: Record<string, string> }> = {};
    const errors: string[] = [];
    /** The names of the artifacts. GitHub gives each one a number as id. */
    const artifacts: string[] = [];
    const secrets = { token: "secret-token", key: "secret-key", copilot: "secret-copilot" };
    const all = verify ? verifyWorkflow.jobs : workflow.jobs;
    for (const [name, job] of Object.entries(all)) {
      const env: Record<string, string> = {};
      const steps: Record<string, { outcome: string; outputs: Record<string, string> }> = {};
      // GitHub also looks at the jobs that those needed.
      const isGood = (one: string): boolean =>
        needs[one]?.result === "success" && [all[one]?.needs ?? []].flat().every(isGood);
      let failed = ![job.needs ?? []].flat().every(isGood);
      const evaluate = (code: string): unknown => {
        const context = {
          env,
          needs,
          steps,
          runner: { temp: at(name, "temp") },
          github: {
            ...{ event, sha, token: secrets.token },
            event_name: verify ? "workflow_dispatch" : "issues",
          },
          job: { workflow_repository: "f/forge", workflow_sha: forgeSha },
          secrets: { ANTHROPIC_API_KEY: secrets.key, COPILOT_GITHUB_TOKEN: secrets.copilot },
          always: () => true,
          cancelled: () => false,
          failure: () => failed,
        };
        const script = code.replaceAll(".artifact-id", '["artifact-id"]');
        return new Function(...Object.keys(context), `return ${script}`)(...Object.values(context));
      };
      /** Without a status function, a condition also asks that nothing failed. */
      const applies = (condition = "true") => {
        const code = condition.replace(/^\$\{\{ (.*) \}\}$/, "$1");
        return (/(always|cancelled|failure)\(/.test(code) || !failed) && Boolean(evaluate(code));
      };
      const outputs: Record<string, string> = {};
      needs[name] = { result: "skipped", outputs };
      if (!applies(job.if)) continue;
      if (name === cancel) {
        needs[name].result = "cancelled";
        continue;
      }
      failed = false;
      const folder = at(name, "workspace");
      const temp = at(name, "temp");
      mkdirSync(folder, { recursive: true });
      mkdirSync(temp);
      const fill = (value: string) =>
        value.replace(/\$\{\{ (.+?) \}\}/g, (_, code: string) => String(evaluate(code) ?? ""));
      for (const [key, value] of Object.entries(job.env)) env[key] = fill(value);
      const runStep = async (step: (typeof job.steps)[number], stepOutputs: object) => {
        const input = Object.fromEntries(Object.entries(step.with).map(([k, v]) => [k, fill(v)]));
        const target = join(folder, input.path ?? "");
        const action = step.uses?.split("@")[0];
        if (action === "actions/checkout") {
          git("clone", "--quiet", `${input.repository ?? "o/r"}.git`, target);
          if (!input.ref) throw new Error("This would check out the default branch");
          git("-C", target, "checkout", "--quiet", "--detach", input.ref);
          if (input.repository === "f/forge") {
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
          const files = (input.path ?? "").trim().split("\n");
          const found = files.filter((file) => existsSync(join(folder, file)));
          if (found.length === 0 && input["if-no-files-found"] === "error")
            throw new Error("empty");
          const id = input.name ?? "";
          if (id === refuse) throw new Error("upload failed");
          for (const file of found) {
            // A folder that is the only path gives its files without its own name.
            const isFolder = files.length === 1 && statSync(join(folder, file)).isDirectory();
            const to = at("artifacts", id, isFolder ? "" : file);
            cpSync(join(folder, file), to, { recursive: true });
          }
          if (found.length > 0)
            Object.assign(stepOutputs, { "artifact-id": String(artifacts.push(id)) });
        } else if (action === "actions/download-artifact") {
          const from = artifacts[Number(input["artifact-ids"]) - 1];
          if (!from) throw new Error("This would download every artifact");
          if (from === lose && name === "report") throw new Error("not found");
          cpSync(at("artifacts", from), resolve(folder, input.path ?? ""), { recursive: true });
        } else if (step.run) {
          const outputFile = join(temp, "output");
          writeFileSync(outputFile, "");
          await promisify(execFile)("bash", ["-e", "-c", fill(step.run)], {
            cwd: folder,
            env: {
              GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
              GITHUB_EVENT_PATH: at("event.json"),
              GITHUB_GRAPHQL_URL: "http://127.0.0.1:1/graphql",
              GITHUB_OUTPUT: outputFile,
              GITHUB_REF: verify?.ref ?? "refs/heads/main",
              GITHUB_REF_NAME: "main",
              GITHUB_REPOSITORY: "o/r",
              GITHUB_RUN_ATTEMPT: "2",
              GITHUB_RUN_ID: "77",
              GITHUB_SERVER_URL: `file://${root}`,
              GITHUB_SHA: sha,
              PATH: `${at("bin")}:${process.env.PATH}`,
              RUNNER_TEMP: temp,
              ...env,
              ...Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, fill(v)])),
            },
          });
          const lines = readFileSync(outputFile, "utf8").split("\n").filter(Boolean);
          Object.assign(stepOutputs, Object.fromEntries(lines.map((line) => line.split("="))));
        }
      };
      for (const [i, step] of job.steps.entries()) {
        const state = { outcome: "skipped", outputs: {} };
        steps[step.id ?? i] = state;
        if (!applies(step.if)) continue;
        try {
          await runStep(step, state.outputs);
          state.outcome = "success";
        } catch (error) {
          errors.push(`${name}: ${error}`);
          state.outcome = "failure";
          if (!step["continue-on-error"]) failed = true;
        }
      }
      needs[name].result = failed ? "failure" : "success";
      for (const [key, value] of Object.entries(job.outputs ?? {})) outputs[key] = fill(value);
      if (name === "gate" && staging) {
        commit({ "forge.yml": "app: { test: exit 9 }\n", "AGENTS.md": "later rules\n" });
        git("-C", "work", "push", "--quiet", at("o/r.git"), "staging");
      }
      if (name === "publish" && !failed && !alone) {
        // Somebody pushes to the branch before the tests run.
        git("clone", "--quiet", "--branch=forge/issue-9", "o/r.git", "person");
        writeFileSync(at("person/a.txt"), "by a person\n");
        git("-C", "person", "commit", "--quiet", "--all", "--message", "later");
        git("-C", "person", "push", "--quiet");
      }
    }

    const files = readdirSync(root, { recursive: true, encoding: "utf8" });
    expect(files.filter((file) => file.includes("pwned"))).toEqual([]);
    const writes = requests.filter(({ url }) => !url.startsWith("GET"));
    const pushed = git("--git-dir", "o/r.git", "branch", "--list", "forge/issue-9") !== "";
    const artifact = (id: string) =>
      existsSync(at("artifacts", id)) ? readdirSync(at("artifacts", id)).sort() : undefined;
    const reportFolder = at(verify ? "conclude" : "report", "workspace", "verify");
    const show = (what: string) => git("--git-dir", "o/r.git", "show", what);
    /** The text of what the jobs gave to each other, without Forge itself and without images. */
    const texts = files.flatMap((file) => {
      const path = /^artifacts\/(.+\.(?:json|patch))$/.exec(file)?.[1];
      return path && !path.startsWith("forge-cli/") ? [[path, readFileSync(at(file), "utf8")]] : [];
    });
    return {
      errors,
      texts: Object.fromEntries(texts.sort()) as Record<string, string>,
      agentsFile: pushed && staging ? show("forge/issue-9~2:AGENTS.md") : undefined,
      uploaded: { results: artifact("test-results"), screenshots: artifact("screenshots") },
      inReport: existsSync(reportFolder) ? readdirSync(reportFolder).sort() : undefined,
      // Without the review when the repo did not ask for one, and without new packages.
      results: Object.entries(needs).flatMap(([name, { result }]) =>
        /^(packages|review|judge)$|\d$/.test(name) && result === "skipped" ? [] : result,
      ),
      writes: writes.map(({ url }) => url),
      bodies: writes.map(({ body }): unknown => (body ? JSON.parse(body) : undefined)),
      files: pushed
        ? git("--git-dir", "o/r.git", "ls-tree", "--name-only", "forge/issue-9").split("\n")
        : undefined,
      text: pushed ? git("--git-dir", "o/r.git", "show", "forge/issue-9~1:a.txt") : undefined,
    };
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** The first run writes a.txt, and later ones do what `next` says. The reviewer wants "fixed". */
export const inRounds = (next: string) => `const fs = require("node:fs");
let result = "Done.";
const prompt = fs.readFileSync(0, "utf8");
if (fs.existsSync("criteria.json")) {
  const isFixed = fs.readFileSync("changes.diff", "utf8").includes("+fixed");
  const verdict = isFixed ? "accepted" : "not_accepted";
  result = JSON.stringify({ verdicts: [{ id: "AC1", verdict, reason: "It must be fixed" }] });
} else if (fs.readFileSync("a.txt", "utf8") === "old\\n") fs.writeFileSync("a.txt", "new\\n");
else if (!prompt.includes("The reviewer did not accept AC1: It must be fixed")) process.exit(1);
else { ${next} }
const end = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1 };
console.log(JSON.stringify({ ...end, result }));`;
export const PROOF = "POST /repos/o/r/issues/41/comments";
