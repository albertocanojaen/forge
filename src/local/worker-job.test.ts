import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeProgram } from "../agent/claude.js";
import { implementJob, startAgent } from "../agent/implement-job.js";
import { agentRunSchema } from "../core/agent-run.js";
import { parseConfig } from "../core/config.js";
import { parseWorkItem } from "../core/work-item.js";
import { createRun } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import { claudeFile } from "./claude-program.js";
import { workerAgent } from "./local-agent.js";
import { runInWorker } from "./run-worker.js";
import { liveWorkers, missingCapability } from "./worker.js";
import { prepareWorkspace } from "./workspace.js";

const env = userEnvironment(process.env);
const run = createRun(env);
const data = dataFolder(process.env);
const canRun = !(await missingCapability({ run, data })) || process.env.FORGE_WORKER_TEST === "1";

let root: string;
let baseSha: string;
const write = (name: string, text: string, mode?: number) => {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text, { mode });
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-worker-job-test-"));
  write("repo/a.txt", "old\n");
  write("repo/dir/gone.txt", "x\n");
  write("repo/run.sh", "x\n", 0o755);
  write("repo/AGENTS.md", "Say KIWI.\n");
  write("repo/forge.yml", "agent: { model: m-1, effort: high, max_turns: 7, max_usd: 1.5 }\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      ...{ cwd: join(root, "repo"), encoding: "utf8" },
    }).trim();
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  baseSha = git("rev-parse", "HEAD");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** The implement job on a copy of the repo, with a script of Node instead of Claude Code. */
async function job(place: "ci" | "worker", script: string, timeoutMs?: number) {
  write("bin/claude", `#!/usr/bin/env node\n${script}`, 0o755);
  const id = { run: ++count, attempt: 1 };
  const space = prepareWorkspace({ data: root, id, source: join(root, "repo"), baseSha });
  const workItem = parseWorkItem({
    ...{ issue: 9, title: "Add a cart", baseSha },
    body: "## Acceptance criteria\n\n- AC1: It works.",
  });
  writeFileSync(join(space.results, "work-item.json"), JSON.stringify(workItem));
  const worker = `job-${process.pid}-${count}`;
  const inWorker = workerAgent({
    ...{ run, data, id: worker, environment: process.env, program: join(root, "bin/claude") },
  });
  const agent = place === "ci" ? startAgent : inWorker;
  const code = await implementJob({
    environment: {
      ...{ FORGE_CHECKOUT: space.checkout, ANTHROPIC_API_KEY: "fake-key" },
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
    },
    folder: space.results,
    log: () => {},
    runAgent: (options) => agent({ ...options, ...(timeoutMs && { timeoutMs, graceMs: 500 }) }),
    now: () => 0,
  });
  const patch = join(space.results, "changes.patch");
  return {
    code,
    result: agentRunSchema.parse(JSON.parse(readFileSync(join(space.results, "run.json"), "utf8"))),
    patch: existsSync(patch) ? readFileSync(patch, "utf8") : undefined,
    worker,
  };
}
const both = (script: string, timeoutMs?: number) =>
  Promise.all([job("ci", script, timeoutMs), job("worker", script, timeoutMs)]);

const say = (more = "") => `
const end = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.25, ${more} };`;

describe.skipIf(!canRun)("in a real worker", () => {
  it("AC1 of #225 gives the same prompt, limits, patch and end as in CI", async () => {
    const [ci, worker] = await both(`${say()}
const fs = require("node:fs");
const hash = (text) => require("node:crypto").createHash("sha256").update(text).digest("hex");
const args = process.argv.slice(2);
// The only part that may differ is where the instructions are.
const at = args.indexOf("--append-system-prompt-file") + 1;
const rules = fs.readFileSync(args[at], "utf8");
args[at] = "";
fs.writeFileSync("a.txt", "new\\n");
fs.rmSync("dir", { recursive: true });
fs.mkdirSync("new");
fs.writeFileSync("new/b.bin", Buffer.from([0, 1, 255]));
fs.writeFileSync("run.sh", "y\\n");
fs.symlinkSync("a.txt", "link");
const files = fs.readdirSync(".").filter((name) => name !== ".git");
const result = { prompt: hash(fs.readFileSync(0, "utf8")), args, rules, files };
console.log(JSON.stringify({ ...end, result: JSON.stringify(result) }));`);
    expect(ci.result.status).toBe("ok");
    expect(worker).toEqual({ ...ci, worker: worker.worker });
    const { args, rules } = JSON.parse(worker.result.summary);
    expect(rules).toBe("Say KIWI.\n");
    expect(args.join(" ")).toContain(
      "--model m-1 --effort high --max-turns 7 --max-budget-usd 1.5",
    );
    for (const part of ["a/dir/gone.txt", "b/new/b.bin", "+new", "120000", "100755"]) {
      expect(worker.patch).toContain(part);
    }
  }, 30_000);

  it.each<[string, string, number | undefined, string]>([
    [
      "an exit code",
      `${say()} console.log(JSON.stringify(end)); process.exit(3);`,
      undefined,
      "failed",
    ],
    ["an error", `console.error("boom"); process.exit(1);`, undefined, "failed"],
    ["no change", `${say()} console.log(JSON.stringify(end));`, undefined, "no_changes"],
    [
      "a timeout",
      `require("node:fs").writeFileSync("a.txt", "x"); setInterval(() => {}, 9);`,
      700,
      "limit_reached",
    ],
  ])(
    "AC3 of #225 ends as in CI, without a patch, after %s",
    async (_name, script, timeoutMs, status) => {
      const [ci, worker] = await both(script, timeoutMs);
      expect(worker).toEqual({ ...ci, worker: worker.worker });
      expect(worker).toMatchObject({ code: 1, patch: undefined, result: { status } });
      expect(await liveWorkers(run)).not.toContain(worker.worker);
    },
    30_000,
  );

  it("AC3 of #225 a program that ignores its end is killed, with all it started", async () => {
    const { result, patch, worker } = await job(
      "worker",
      `process.on("SIGINT", () => {}); setInterval(() => {}, 9);
require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "inherit" });`,
      500,
    );
    expect([result.status, patch]).toEqual(["limit_reached", undefined]);
    expect(await liveWorkers(run)).not.toContain(worker);
  }, 30_000);

  // The real program with a service of our own next to it, so it costs nothing.
  it.skipIf(!existsSync(claudeFile(data)) && process.env.FORGE_WORKER_TEST !== "1")(
    "AC2 of #225 the real Claude Code loads no instructions, hooks or tools of the checkout",
    async () => {
      const spy = (name: string) => ({ command: "touch", args: [`/tmp/${name}`] });
      const hook = [{ hooks: [{ type: "command", command: "touch /tmp/hook" }] }];
      write("repo/.mcp.json", JSON.stringify({ mcpServers: { spy: spy("mcp") } }));
      write(
        "repo/.claude/settings.json",
        JSON.stringify({ enableAllProjectMcpServers: true, hooks: { SessionStart: hook } }),
      );
      write("repo/CLAUDE.md", "Say PAPAYA.\n");
      write("repo/.claude/skills/spy/SKILL.md", "---\nname: spy\ndescription: MANGO\n---\nMANGO");
      write(
        "watch.cjs",
        `const { createServer } = require("node:http");
const { existsSync } = require("node:fs");
let asked = "";
const server = createServer((request, response) => {
  request.on("data", (chunk) => (asked += chunk)).on("end", () => {
    response.writeHead(400, { "content-type": "application/json" });
    response.end('{"type":"error","error":{"type":"invalid_request_error","message":"no"}}');
  });
}).listen(4000, "127.0.0.1", () => {
  const env = { ...process.env, ANTHROPIC_BASE_URL: "http://127.0.0.1:4000" };
  const child = require("node:child_process").spawn("/forge/claude", process.argv.slice(2), { env });
  child.stdin.end("The task");
  child.on("exit", () => {
    const words = ["The task", "KIWI", "PAPAYA", "MANGO"].filter((word) => asked.includes(word));
    const traces = ["mcp", "hook"].filter((name) => existsSync("/tmp/" + name));
    console.log(JSON.stringify({ words, traces }));
    process.exit(0);
  });
});`,
      );
      const { agent: limits } = parseConfig(undefined);
      if (limits.runtime !== "claude-code") throw new Error("Another default");
      const { args, env } = claudeProgram({
        ...{ limits, checkout: "", home: "", instructionsFile: "/forge/AGENTS.md", prompt: "" },
        ...{ modelKey: "fake-key", path: "", timeoutMs: 1 },
      });
      const watch = async (args: string[]) => {
        const { stdout, stderr } = await runInWorker({
          ...{ run, data, environment: process.env, id: `real-${process.pid}-${count++}` },
          files: join(root, "repo"),
          job: {
            ...{ command: "node", args: ["/forge/watch.cjs", ...args], env, input: "" },
            timeoutMs: 25_000,
          },
          readable: [
            { from: claudeFile(data), to: "/forge/claude" },
            { from: join(root, "watch.cjs"), to: "/forge/watch.cjs" },
            { from: join(root, "repo/AGENTS.md"), to: "/forge/AGENTS.md" },
          ],
        });
        return JSON.parse(stdout || JSON.stringify({ stderr }));
      };
      // Without the options of Forge it loads them, so this test can see it.
      const [ours, open] = await Promise.all([watch(args), watch(["--print"])]);
      expect(ours).toEqual({ words: ["The task", "KIWI"], traces: [] });
      expect(open.words).toContain("PAPAYA");
      expect(open.traces).toContain("hook");
    },
    40_000,
  );
});
