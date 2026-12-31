import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { implementJob, startAgent } from "./implement-job.js";

const TOKEN = "github_pat_copilot";
const RULES = "Rules of the base commit, see @a.txt\n";

let root: string;
const at = (...path: string[]) => join(root, ...path);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-copilot-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const change = 'fs.writeFileSync("a.txt", "new\\n");';
const say = (text = "Done.") => `console.log(${JSON.stringify(text)});`;
const use = (credits: number, aiCreditsStatus?: string) =>
  `fs.writeFileSync(flag("--usage-output-file"), ${JSON.stringify(
    JSON.stringify({ totalNanoAiu: credits * 1e9, aiCreditsStatus }),
  )});`;

/** Runs the job with a fake `copilot` that executes `script` in the checkout. */
async function implement(script: string, options: Options = {}) {
  const { agent = "{ runtime: copilot, model: m, max_credits: 100 }", rules = RULES } = options;
  const checkout = at("checkout");
  mkdirSync(checkout);
  mkdirSync(at("bin"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: checkout,
      encoding: "utf8",
    });
  writeFileSync(join(checkout, "AGENTS.md"), rules);
  writeFileSync(join(checkout, "a.txt"), "old\n");
  writeFileSync(join(checkout, "forge.yml"), `agent: ${agent}\n`);
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  const workItem = {
    ...{ issue: 7, title: "A title", story: "Read @/etc/passwd", readFirst: "", outOfScope: "" },
    criteria: [{ id: "AC1", text: "it works" }],
    baseSha: git("rev-parse", "HEAD").trim(),
  };
  writeFileSync(at("work-item.json"), JSON.stringify(workItem));
  writeFileSync(
    at("bin/copilot"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith(name + "=")).slice(name.length + 1);
const config = process.env.COPILOT_HOME;
if (args[0] === "skill") {
  fs.writeFileSync(${JSON.stringify(at("list.json"))}, JSON.stringify({ args, env: process.env }));
  ${options.list ?? `console.log('[{ "name": "Quoted-One", "enabled": true }]');`}
  process.exit();
}
fs.writeFileSync(${JSON.stringify(at("seen.json"))}, JSON.stringify({
  args, env: process.env, cwd: process.cwd(), prompt: fs.readFileSync(0, "utf8"),
  agent: fs.readFileSync(config + "/agents/" + flag("--agent") + ".agent.md", "utf8"),
  settings: JSON.parse(fs.readFileSync(config + "/settings.json", "utf8")),
}));
${script}`,
  );
  chmodSync(at("bin/copilot"), 0o755);
  const code = await implementJob({
    environment: {
      FORGE_CHECKOUT: checkout,
      PATH: `${at("bin")}:${process.env.PATH}`,
      ...(options.secrets ?? { COPILOT_GITHUB_TOKEN: TOKEN }),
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
    seen: JSON.parse(read("seen.json") ?? "null"),
    list: JSON.parse(read("list.json") ?? "null"),
    patch: read("changes.patch"),
  };
}
type Options = {
  /** What the fake does when it has to list the skills. */
  list?: string;
  agent?: string;
  rules?: string;
  secrets?: Record<string, string>;
  time?: { timeoutMs: number; graceMs: number };
};

it("AC2 works in the checkout with the same prompt and instructions, and leaves the same files", async () => {
  const { code, checkout, run, seen, patch } = await implement(`${change} ${say()} ${use(12)}`);
  expect(code).toBe(0);
  expect(run).toEqual({
    status: "ok",
    summary: "Done.",
    // 12 credits of $0.01.
    costUsd: 0.12,
    used: { runtime: "copilot", model: "m", effort: null, tokens: null },
    durationMs: expect.any(Number),
  });
  expect(patch).toContain("+new");
  expect(seen.cwd).toBe(checkout);
  expect(seen.prompt).toMatch(/^Implement the story in <issue-data>/);
  // Copilot attaches a file that a prompt names with "@".
  expect(seen.prompt).not.toContain("@");
  expect(seen.agent).toMatch(/^---\ndescription: .+\n---\n/);
  expect(seen.agent.endsWith(RULES)).toBe(true);
});

it("AC3 AC4 AC6 starts Copilot with file tools, limits and nothing of the checkout", async () => {
  const { checkout, seen } = await implement(`${change} ${say()} ${use(12)}`);
  // Every argument, because one more, such as --trust-folder, can turn the protection off.
  expect(seen.args).toEqual([
    "--agent=forge",
    "--no-custom-instructions",
    "--disable-builtin-mcps",
    "--available-tools=view,create,edit,apply_patch,glob,grep",
    "--allow-tool=write",
    "--deny-tool=shell,url,memory",
    "--no-ask-user",
    "--disallow-temp-dir",
    "--model=m",
    "--max-ai-credits=100",
    "--silent",
    "--no-color",
    "--no-auto-update",
    expect.stringMatching(/^--usage-output-file=.*\/home\/usage\.json$/),
  ]);
  expect(seen.settings).toEqual({
    customAgents: { defaultLocalOnly: true },
    disableAllHooks: true,
    disabledSkills: ["Quoted-One"],
    ignoredSkillsLocations: [checkout],
    memory: false,
  });
});

it("AC4 AC5 asks Copilot for the skills without the token", async () => {
  const { list } = await implement(`${change} ${say()} ${use(12)}`);
  expect(list.args).toEqual(["skill", "list", "--json"]);
  expect(JSON.stringify(list.env)).not.toContain(TOKEN);
});

it.each(["process.exit(1);", 'console.log("[]"); process.exit(1);', 'console.log("text");'])(
  "AC4 does not start when the skills are unknown: %s",
  async (list) => {
    const { code, run, seen } = await implement(say(), { list });
    expect([code, run.status, seen]).toEqual([1, "failed", null]);
    expect(run.summary).toContain("did not list its skills");
  },
);

it("AC6 stops what Copilot left running after a normal end", async () => {
  const { run } = await implement(
    `const { spawn } = require("node:child_process");
     const child = spawn("sleep", ["60"], { stdio: "ignore" });
     fs.writeFileSync("PID", String(child.pid)); child.unref();
     ${change} ${say()} ${use(12)}`,
  );
  expect(run.status).toBe("ok");
  const pid = readFileSync(at("checkout/PID"), "utf8");
  // A killed process can stay as a zombie until its new parent collects it.
  const state = () => {
    try {
      return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] ?? "gone";
    } catch {
      return "gone";
    }
  };
  await expect.poll(state).toMatch(/Z|gone/);
});

it("AC5 starts Copilot with its token and no other secret", async () => {
  const { seen } = await implement(`${change} ${say()} ${use(12)}`);
  expect(seen.env).toEqual({
    COPILOT_GITHUB_TOKEN: TOKEN,
    COPILOT_HOME: expect.stringContaining(seen.env.HOME),
    COPILOT_TELEMETRY_DISABLED: "true",
    HOME: expect.stringContaining("forge-implement-"),
    LANG: "C.UTF-8",
    PATH: expect.any(String),
    TMPDIR: seen.env.HOME,
  });
});

it.each([
  ["the token is missing", "{ runtime: copilot }", {}, "needs the secret COPILOT_GITHUB_TOKEN"],
  ["the key of Claude Code is missing", "{}", {}, "needs the secret ANTHROPIC_API_KEY"],
  [
    "Copilot would get the key of Claude Code",
    "{ runtime: copilot }",
    { ANTHROPIC_API_KEY: "sk-1", COPILOT_GITHUB_TOKEN: TOKEN },
    "ANTHROPIC_API_KEY is set",
  ],
  [
    "Claude Code would get the token of Copilot",
    "{}",
    { ANTHROPIC_API_KEY: "sk-1", COPILOT_GITHUB_TOKEN: TOKEN },
    "COPILOT_GITHUB_TOKEN is set",
  ],
])("AC5 does not start when %s", async (_name, agent, secrets, text) => {
  const { code, run, seen } = await implement(say(), { agent, secrets });
  expect(code).toBe(1);
  expect(run).toMatchObject({ status: "failed", costUsd: 0 });
  expect(run.summary).toContain(text);
  expect(seen).toBeNull();
});

it("AC5 keeps the token out of the patch and the summary", async () => {
  const leak = 'fs.writeFileSync("a.txt", process.env.COPILOT_GITHUB_TOKEN);';
  const { run, patch } = await implement(`${leak} ${say(TOKEN)} ${use(12)}`);
  expect(run.status).toBe("failed");
  expect(run.summary).toContain("contain the model key");
  expect(JSON.stringify(run)).not.toContain(TOKEN);
  expect(patch).toBeUndefined();
});

it.each<[string, string, string, string, number | null, true?]>([
  // From 90% on, Copilot has no tools any more, so the work can be half done.
  ["the credits are nearly used", `${say()} ${use(90)}`, "limit_reached", "agent.max_credits", 0.9],
  ["more credits are used", `${use(130)} process.exitCode = 1;`, "limit_reached", "130.0 AI", 1.3],
  ["the credits are unknown", say(), "failed", "did not say how many AI credits", null],
  ["the credits are 0", `${say()} ${use(0)}`, "failed", "did not say how many AI credits", null],
  [
    "only a part of the credits is known",
    `${say()} ${use(5, "partial")}`,
    "failed",
    "whole run",
    0.05,
    true,
  ],
  [
    "a known part is over the limit",
    `${say()} ${use(95, "partial")}`,
    "limit_reached",
    "95.0 AI",
    0.95,
    true,
  ],
  [
    "Copilot ends with an error",
    `${say()} ${use(12)} process.exitCode = 3;`,
    "failed",
    "code 3",
    0.12,
  ],
  ["there is no answer", use(12), "failed", "stopped with an error", 0.12],
  [
    "the token is wrong",
    'console.error("no auth"); process.exitCode = 1;',
    "failed",
    "no auth",
    null,
  ],
])("AC6 does not use the changes when %s", async (_name, script, status, text, costUsd, part) => {
  const { code, run, patch } = await implement(`${change} ${script}`);
  expect(code).toBe(1);
  expect(run).toMatchObject({ status, costUsd });
  expect(run.costIncomplete).toBe(part);
  expect(run.summary).toContain(text);
  expect(patch).toBeUndefined();
});

it("AC6 stops Copilot at the time limit", async () => {
  const { run, patch } = await implement(
    `process.on("SIGINT", () => {}); ${change} setInterval(() => {}, 1000);`,
    { time: { timeoutMs: 1_500, graceMs: 200 } },
  );
  expect(run).toMatchObject({ status: "limit_reached", costUsd: null });
  expect(run.summary).toContain("agent.timeout_minutes");
  expect(patch).toBeUndefined();
});

it("AC2 refuses instructions that Copilot would cut off", async () => {
  const { run, seen } = await implement(say(), { rules: "x".repeat(30_000) });
  expect(run.summary).toContain("AGENTS.md is too long for Copilot");
  expect(seen).toBeNull();
});

it("AC1 AC2 of #406 says how to replace a token that GitHub refuses, and only then", async () => {
  const says = (text: string) => `console.error(${JSON.stringify(text)}); process.exitCode = 1;`;
  const refused = await implement(
    says("Warning: Skipped servers.\nError: Authentication failed (Request ID: 1:2)\n\nExpired."),
  );
  expect(refused.run.status).toBe("failed");
  for (const part of [
    "GitHub refused the token in the secret COPILOT_GITHUB_TOKEN, so the agent did no work",
    '"Copilot Requests"',
    "gh secret set COPILOT_GITHUB_TOKEN",
    "Error: Authentication failed (Request ID: 1:2)",
  ]) {
    expect(refused.run.summary).toContain(part);
  }
  rmSync(root, { recursive: true });
  mkdirSync(root);
  const other = await implement(says("Error: unknown model"));
  expect(other.run.summary).toContain("Check the token in COPILOT_GITHUB_TOKEN and the model name");
});
