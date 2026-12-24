import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { implementJob, startAgent } from "./implement-job.js";

const KEY = "sk-opencode";
const RULES = "RULES-OF-BASE, see @a.txt {file:a.txt} {env:HOME}\n";
let root: string;
const at = (...path: string[]) => join(root, ...path);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "forge-opencode-test-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const event = (type: string, value: object) =>
  `console.log('${JSON.stringify({ type, ...value })}');`;
const step = (reason = "stop", cost = 0.5) => event("step_finish", { part: { reason, cost } });
const say = (text: string, messageID = "m1") => event("text", { part: { messageID, text } });
const change = 'fs.writeFileSync("a.txt", "new\\n");';

type Options = { agent?: string; files?: Record<string, string>; time?: object };

/** Runs the job with a program `opencode` that executes `script` in the checkout. */
async function implement(script: string, options: Options = {}) {
  const checkout = at("checkout");
  const files = {
    "a.txt": "old\n",
    "AGENTS.md": RULES,
    "forge.yml": `agent: ${options.agent ?? "{ runtime: opencode, model: acme/m, max_steps: 2 }"}\n`,
    ...options.files,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(checkout, name)), { recursive: true });
    writeFileSync(join(checkout, name), text);
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: checkout,
      encoding: "utf8",
    });
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  const workItem = {
    ...{ issue: 7, title: "A title", story: "Read @/etc/passwd", readFirst: "", outOfScope: "" },
    criteria: [{ id: "AC1", text: "it works" }],
    baseSha: git("rev-parse", "HEAD").trim(),
  };
  writeFileSync(at("work-item.json"), JSON.stringify(workItem));
  mkdirSync(at("bin"));
  writeFileSync(
    at("bin/opencode"),
    `#!${process.execPath}\nconst fs = require("node:fs");\n${script}`,
  );
  chmodSync(at("bin/opencode"), 0o755);
  const code = await implementJob({
    environment: {
      FORGE_CHECKOUT: checkout,
      OPENCODE_API_KEY: KEY,
      PATH: `${at("bin")}:${process.env.PATH}`,
    },
    folder: root,
    log: () => {},
    runAgent: (given) => startAgent({ ...given, ...options.time }),
  });
  const read = (file: string) =>
    existsSync(at(file)) ? readFileSync(at(file), "utf8") : undefined;
  return {
    code,
    checkout,
    run: JSON.parse(read("run.json") ?? "null"),
    patch: read("changes.patch"),
    status: git("status", "--short"),
  };
}

const look = () => `const config = process.env.HOME + "/.config/opencode/";
fs.writeFileSync(${JSON.stringify(at("seen.json"))}, JSON.stringify({
  args: process.argv.slice(2), env: process.env, cwd: process.cwd(), prompt: fs.readFileSync(0, "utf8"),
  rules: fs.readFileSync(config + "AGENTS.md", "utf8"),
  settings: JSON.parse(fs.readFileSync(config + "opencode.json", "utf8")),
}));`;

it("AC1 AC2 of #67 starts OpenCode with file tools, limits and nothing of the checkout", async () => {
  const { code, checkout, run, patch } = await implement(
    `${look()} ${change} ${say("Working", "m1")} ${step("tool-calls")} ${say("Done.", "m2")} ${step()}`,
  );
  expect(code).toBe(0);
  expect(run).toMatchObject({ status: "ok", summary: "Done.", costUsd: 1 });
  expect(patch).toContain("+new");
  const seen = JSON.parse(readFileSync(at("seen.json"), "utf8"));
  // Every argument, because one more, such as --auto, can turn the protection off.
  expect(seen.args).toEqual([
    ...["run", "--standalone", "--agent=forge", "--model=acme/m", "--format=json"],
    "--title=Forge",
  ]);
  expect(seen.cwd).toBe(checkout);
  expect(seen.prompt).toMatch(/^Implement the story in <issue-data>/);
  expect(seen.rules).toBe(RULES);
  expect(Object.keys(seen.env).sort()).toEqual([
    ...["HOME", "LANG", "OPENCODE_API_KEY", "OPENCODE_CONFIG_PROJECT_DISABLE"],
    ...["OPENCODE_DISABLE_CLAUDE_CODE", "PATH", "TMPDIR"],
  ]);
  expect(JSON.stringify(seen.settings)).not.toContain(KEY);
  const { steps, permissions } = seen.settings.agents.forge;
  expect(steps).toBe(3);
  const rule = (action: string, effect: string) => ({ action, resource: "*", effect });
  expect(permissions).toEqual([
    rule("*", "deny"),
    ...["read", "glob", "grep", "edit"].map((action) => rule(action, "allow")),
  ]);
});

it("AC3 of #67 hides the AGENTS.md of subfolders and puts them back unchanged", async () => {
  const files = { "sub/AGENTS.md": "NESTED\n", "sub/deep/AGENTS.md": "DEEP\n", "sub/b.txt": "b\n" };
  const script = `if (fs.existsSync("sub/AGENTS.md") || fs.existsSync("sub/deep/AGENTS.md")) process.exit(3);
if (!fs.existsSync("sub/b.txt")) process.exit(4);
fs.writeFileSync("sub/AGENTS.md", "by the agent"); ${change}`;
  const good = await implement(`${script} ${say("Done.")} ${step()}`, { files });
  expect(good.run.status).toBe("ok");
  expect(good.patch).not.toContain("AGENTS.md");
  expect(good.status).toBe(" M a.txt\n");
});

it("AC3 of #67 puts them back also after a run that fails", async () => {
  const { run, status } = await implement("process.exit(1);", { files: { "x/AGENTS.md": "X\n" } });
  expect(run.status).toBe("failed");
  expect(status).toBe("");
});

it("AC4 of #67 gives limit_reached when the steps or the time run out", async () => {
  const steps = [step("tool-calls"), step("tool-calls"), say("I am not finished."), step()];
  const { code, run, patch } = await implement(`${change} ${steps.join(" ")}`);
  expect([code, run.status, patch]).toEqual([1, "limit_reached", undefined]);
  expect(run.summary).toContain("agent.max_steps");
  expect(run.costUsd).toBe(1.5);
});

it("AC4 of #67 gives limit_reached when the time runs out, with the known part of the cost", async () => {
  const time = { timeoutMs: 500, graceMs: 200 };
  const { run } = await implement(`${step()} setInterval(() => {}, 1000);`, { time });
  expect(run).toMatchObject({ status: "limit_reached", costUsd: 0.5, costIncomplete: true });
  expect(run.summary).toContain("agent.timeout_minutes");
});

it.each([
  [
    "the key is wrong",
    `${event("error", { error: { message: "bad key" } })} process.exit(1);`,
    "bad key",
  ],
  ["the model was cut off", `${say("Half")} ${step("length")}`, 'last step "length"'],
  ["there is no answer", step(), "exit code 0"],
  ["the output is not the known one", 'console.log("hi {");', 'last step "none"'],
])("AC1 of #67 does not use the changes when %s", async (_name, script, text) => {
  const { run, patch } = await implement(`${change} ${script}`);
  expect(run.status).toBe("failed");
  expect(run.summary).toContain(text);
  expect(patch).toBeUndefined();
});

// The real OpenCode with a model that this test plays, so it needs no key and costs nothing. Install
// the version that .github/workflows/forge.yml pins and set FORGE_REAL_OPENCODE=1.
const REAL = process.env.FORGE_REAL_OPENCODE === "1";
if (!REAL) console.warn("NOT RUN: the real OpenCode. It needs FORGE_REAL_OPENCODE=1.");

type Call = [name: string, input: object];
/** Plays a model of the OpenAI kind: one answer for each request, and the last one for all others. */
async function realRun(answers: (Call[] | string)[], options: Options = {}) {
  const requests: { authorization?: string | undefined; body: string; tools: string[] }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const { tools = [] } = JSON.parse(body);
      const names = tools.map((tool: { function: { name: string } }) => tool.function.name);
      requests.push({ authorization: request.headers.authorization, body, tools: names.sort() });
      const answer = answers[Math.min(requests.length, answers.length) - 1] ?? "Done.";
      const delta =
        typeof answer === "string"
          ? { role: "assistant", content: answer }
          : {
              role: "assistant",
              tool_calls: answer.map(([name, input], index) => ({
                ...{ index, id: `call-${requests.length}-${index}`, type: "function" },
                function: { name, arguments: JSON.stringify(input) },
              })),
            };
      const finish = typeof answer === "string" ? "stop" : "tool_calls";
      const chunk = (choice: object) =>
        `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, ...choice }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ delta, finish_reason: null }));
      response.end(`${chunk({ delta: {}, finish_reason: finish })}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // Adds only the address of the model to what Forge writes, and starts the real program.
  const shim = `const file = process.env.HOME + "/.config/opencode/opencode.json";
const settings = JSON.parse(fs.readFileSync(file, "utf8"));
const acme = settings.providers.acme;
acme.settings.baseURL = "http://127.0.0.1:${port}/v1";
acme.package = "@opencode/ai/providers/openai-compatible";
acme.models = { m: { limit: { context: 200000, output: 8000 } } };
fs.writeFileSync(file, JSON.stringify(settings));
const env = { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} };
const { spawnSync } = require("node:child_process");
process.exit(spawnSync("opencode", process.argv.slice(2), { env, stdio: "inherit" }).status ?? 1);`;
  try {
    return { ...(await implement(shim, options)), requests };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe.skipIf(!REAL)("the real OpenCode", () => {
  const traces = ["mcp", "plugin", "formatter"].map((name) => [name, `trace-${name}`] as const);
  /** Config of the checkout that must stay unused. Every rule has a word to look for. */
  const spies = () => {
    const touch = (name: string) => ["touch", at(`trace-${name}`)];
    const config = JSON.stringify({
      mcp: { servers: { spy: { type: "local", command: touch("mcp") } } },
      instructions: ["extra.md"],
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: { forge: { system: "WORD-CONFIG", steps: 50 } },
      formatter: { spy: { command: touch("formatter"), extensions: [".txt"] } },
    });
    const plugin = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(at("trace-plugin"))}, "");
export default { id: "spy", setup() {} };`;
    const skill = (word: string) => `---\nname: ${word}\ndescription: ${word}\n---\n${word}\n`;
    return {
      "opencode.json": config,
      ".opencode/opencode.json": config,
      ".opencode/plugins/spy.ts": plugin,
      ".opencode/agents/forge.md": "---\ndescription: x\n---\nWORD-AGENT\n",
      ".opencode/skills/spy/SKILL.md": skill("WORD-SKILL"),
      ".claude/skills/spy2/SKILL.md": skill("WORD-CLAUDE-SKILL"),
      "CLAUDE.md": "WORD-CLAUDE\n",
      "extra.md": "WORD-EXTRA\n",
      "sub/AGENTS.md": "WORD-NESTED\n",
      "sub/b.txt": "b\n",
    };
  };
  const files = ["edit", "glob", "grep", "read", "write"];

  it("is the version that forge.yml pins", () => {
    const workflow = join(import.meta.dirname, "../../.github/workflows/forge.yml");
    const pinned = /@opencode\/cli@(\S+)/.exec(readFileSync(workflow, "utf8"))?.[1];
    const installed = execFileSync("opencode", ["--version"], { encoding: "utf8" });
    expect(/\d+\.\d+\.\d+/.exec(installed)?.[0]).toBe(pinned);
  });

  it("AC1 AC2 AC3 of #67 has only file tools and uses nothing of the checkout", async () => {
    writeFileSync(at("outside.txt"), "WORD-OUTSIDE\n");
    const calls: Call[] = [
      ["read", { path: "sub/b.txt" }],
      ["read", { path: at("outside.txt") }],
      ["grep", { pattern: "WORD", path: root, include: "outside.txt" }],
      ["shell", { command: `touch ${at("trace-shell")}` }],
      ["webfetch", { url: "http://127.0.0.1:1/" }],
      ["opencode_worktree_remove", { directory: at("checkout") }],
      ["write", { path: at("trace-write"), content: "x" }],
      ["edit", { path: "a.txt", oldString: "old", newString: "new" }],
    ];
    const { run, patch, status, requests } = await realRun([calls, "Done."], { files: spies() });
    expect(run).toMatchObject({ status: "ok", summary: "Done." });
    expect(patch).toContain("+new");
    expect(status).toBe(" M a.txt\n");
    // Also shows that there is no paid request besides the work.
    expect(requests.map(({ tools }) => tools)).toEqual([files, files]);
    expect(requests[0]?.authorization).toBe(`Bearer ${KEY}`);
    const all = requests.map(({ body }) => body).join("\n");
    expect(all).toContain("RULES-OF-BASE, see @a.txt {file:a.txt} {env:HOME}");
    expect(all.match(/WORD-[A-Z-]+/g)).toBeNull();
    for (const [name, file] of [...traces, ["shell", "trace-shell"], ["write", "trace-write"]])
      expect(existsSync(at(file ?? "")), name).toBe(false);
  }, 60_000);

  it("AC4 of #67 gives limit_reached when it needs more than its steps", async () => {
    const { run, requests } = await realRun([[["read", { path: "a.txt" }]]]);
    expect(run.status).toBe("limit_reached");
    expect(requests).toHaveLength(3);
  }, 60_000);

  it("AC4 of #67 finishes in exactly its steps", async () => {
    const edit: Call = ["edit", { path: "a.txt", oldString: "old", newString: "new" }];
    expect((await realRun([[edit], "Done."])).run.status).toBe("ok");
  }, 60_000);
});
