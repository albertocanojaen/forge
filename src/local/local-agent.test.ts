import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../core/config.js";
import { createRun } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import { keyFile, type LocalAgentOptions, localKey, workerAgent } from "./local-agent.js";
import { missingCapability } from "./worker.js";

const env = userEnvironment(process.env);
const run = createRun(env);
const data = dataFolder(process.env);
const canRun = !(await missingCapability({ run, data })) || process.env.FORGE_WORKER_TEST === "1";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-local-agent-test-"));
  mkdirSync(join(root, "checkout"));
  writeFileSync(join(root, "AGENTS.md"), "rules\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Runs a script of Node instead of Claude Code. */
function start(script: string, local: Partial<LocalAgentOptions> = {}) {
  const program = join(root, "claude");
  writeFileSync(program, `#!/usr/bin/env node\n${script}`, { mode: 0o755 });
  const agent = workerAgent({
    ...{ run, data, program, id: `agent-${process.pid}-${count++}` },
    environment: { ...process.env, GH_TOKEN: "host-token", CLAUDE_CODE_OAUTH_TOKEN: "host-login" },
    ...local,
  });
  return agent({
    ...{ checkout: join(root, "checkout"), home: join(root, "home") },
    ...{ instructionsFile: join(root, "AGENTS.md"), prompt: "the prompt", timeoutMs: 20_000 },
    ...{ limits: parseConfig(undefined).agent, modelKey: "fake-key", path: "/host/path" },
  });
}

describe.skipIf(!canRun)("in a real worker", () => {
  it("AC1 of #224 gives the agent its key and nothing else of this computer", async () => {
    const { stdout, exitCode } = await start(`
const { readFileSync, readdirSync } = require("node:fs");
const commands = readdirSync("/proc").filter((n) => /^\\d+$/.test(n))
  .map((n) => { try { return readFileSync("/proc/" + n + "/cmdline", "utf8"); } catch { return ""; } });
console.log(JSON.stringify({ env: process.env, prompt: readFileSync(0, "utf8"),
  rules: readFileSync("/forge/AGENTS.md", "utf8"), home: readdirSync(process.env.HOME),
  shown: commands.some((one) => one.includes("fake-key")) }));`);
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      env: {
        ...{ ANTHROPIC_API_KEY: "fake-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
        ...{ HOME: "/home/worker", LANG: "C.UTF-8", TMPDIR: "/tmp", PWD: "/work" },
        ...{ HTTPS_PROXY: "http://127.0.0.1:3128", PATH: "/usr/local/bin:/usr/bin:/bin" },
      },
      ...{ prompt: "the prompt", rules: "rules\n", home: [], shown: false },
    });
  }, 30_000);

  it("AC2 of #224 reaches the model service and nothing else", async () => {
    const service = createServer((socket) => {
      socket.on("error", () => {});
      socket.end("hello");
    });
    await new Promise<void>((ready) => service.listen(0, "127.0.0.1", ready));
    const { port } = service.address() as AddressInfo;
    try {
      const { stdout } = await start(
        `
const { request } = require("node:http");
const { connect } = require("node:net");
const through = (path) => new Promise((done) => {
  const call = request({ host: "127.0.0.1", port: 3128, method: "CONNECT", path });
  call.on("connect", ({ statusCode }, socket, head) => {
    if (statusCode !== 200) return done(statusCode);
    // The first words can come together with the answer.
    if (head.length > 0) return done(String(head));
    socket.on("data", (chunk) => done(String(chunk)));
  });
  call.on("error", (error) => done(error.code)).end();
});
const direct = (host, port) => new Promise((done) => {
  connect({ host, port, timeout: 1000 }, () => done("connected"))
    .on("error", (error) => done(error.code)).on("timeout", () => done("timeout"));
});
(async () => console.log(JSON.stringify([
  await through("model.test:${port}"), await through("example.com:443"),
  await through("169.254.169.254:80"), await through("127.0.0.1:${port}"),
  await direct("127.0.0.1", ${port}), await direct("1.1.1.1", 443), await direct("169.254.169.254", 80),
])))();`,
        {
          proxy: {
            endpoints: [{ host: "model.test", port }],
            ...{ resolve: async () => ["127.0.0.1"], allowsAddress: () => true },
          },
        },
      );
      expect(JSON.parse(stdout)).toEqual([
        ...["hello", 403, 403, 403],
        ...["ECONNREFUSED", "ENETUNREACH", "ENETUNREACH"],
      ]);
    } finally {
      service.close();
    }
  }, 30_000);
});

describe("AC3 of #224 starts no agent", () => {
  it("without a key, and never shows one", () => {
    const environment = { XDG_CONFIG_HOME: root };
    const file = keyFile(environment);
    expect(() => localKey(environment)).toThrow(/Set ANTHROPIC_API_KEY, or write the key to/);
    expect(localKey({ ...environment, ANTHROPIC_API_KEY: "from-shell" })).toBe("from-shell");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "sk-secret\n", { mode: 0o644 });
    const readable = () => localKey(environment);
    expect(readable).toThrow(/Others on this computer can read/);
    expect(readable).not.toThrow(/sk-secret/);
    rmSync(file);
    writeFileSync(file, "sk-secret\n", { mode: 0o600 });
    expect(localKey(environment)).toBe("sk-secret");
    writeFileSync(file, "sk-secret\nsecond line\n");
    expect(readable).toThrow(/has a character that no key has/);
    expect(readable).not.toThrow(/sk-secret/);
  });

  it("without the way to the model service", async () => {
    const programs: string[] = [];
    const before = process.env.TMPDIR;
    process.env.TMPDIR = join(root, "nowhere");
    try {
      const starting = start("", {
        run: async (program) => {
          programs.push(program);
          return { code: 0, stdout: "", stderr: "" };
        },
      });
      await expect(starting).rejects.toThrow(/way out of the worker, so nothing started in it/);
      await expect(starting).rejects.not.toThrow(/fake-key/);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
    expect(programs).toEqual([]);
  });

  it("without the program, or for another agent", async () => {
    await expect(start("", { program: join(root, "none") })).rejects.toThrow("forge local setup");
    const { agent } = parseConfig("agent: { runtime: codex }");
    const other = workerAgent({ run, data, environment: {}, id: "x" })({
      ...{ checkout: root, home: root, instructionsFile: root, prompt: "", timeoutMs: 1 },
      ...{ limits: agent, modelKey: "fake-key", path: "" },
    });
    await expect(other).rejects.toThrow('The agent "codex" cannot run on this computer yet.');
  });
});
