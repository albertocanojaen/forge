import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_GUIDE } from "../core/agent-guide.js";
import { readAgentExit } from "../core/agent-run.js";
import { runCodex } from "./codex.js";

const KEY = "sk-codex";
const RULES = 'RULES-OF-BASE "x" \u007f, see @a.txt\n';
let root: string;
const at = (...path: string[]) => join(root, ...path);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "forge-codex-test-")));
  mkdirSync(at("bin"));
  mkdirSync(at("home"));
  put("checkout/a.txt", "old\n");
  put("rules.md", RULES);
  execFileSync("git", ["init", "--quiet"], { cwd: at("checkout") });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(name: string, text: string, mode?: number) {
  mkdirSync(dirname(at(name)), { recursive: true });
  writeFileSync(at(name), text, { mode });
}

type Options = { model?: string; tokens?: number; readOnly?: boolean; timeoutMs?: number };
/** Runs a program `codex` with this source, and reads its end as the jobs do. */
async function run(program: string, options: Options = {}) {
  put("bin/codex", program, 0o755);
  const limits = {
    ...({ runtime: "codex", timeout_minutes: 1 } as const),
    model: options.model ?? "gpt-6.2-sol",
    max_tokens: options.tokens ?? 100_000,
  };
  const exit = await runCodex({
    ...{ checkout: at("checkout"), home: at("home"), instructionsFile: at("rules.md") },
    ...{ prompt: "Do it.", limits, modelKey: KEY, graceMs: 200 },
    path: `${at("bin")}:${process.env.PATH}`,
    timeoutMs: options.timeoutMs ?? 50_000,
    readOnly: options.readOnly ?? false,
  });
  return readAgentExit(exit, limits);
}

const script = (...lines: string[]) => `#!${process.execPath}\n${lines.join("\n")}`;
const print = (event: object) => `console.log(${JSON.stringify(JSON.stringify(event))});`;
const say = (text: string) =>
  print({ type: "item.completed", item: { type: "agent_message", text } });
const usage = { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 };
const done = print({ type: "turn.completed", usage });
const fail = (message: string) => print({ type: "turn.failed", error: { message } });

it("AC1 of #25 takes the last answer and the tokens, and never makes up a price", async () => {
  const end = await run(script(say("First"), say("Last"), done));
  expect(end).toEqual({
    ...{ status: "ok", summary: "Last", costUsd: null },
    used: {
      ...{ runtime: "codex", model: "gpt-6.2-sol", effort: null },
      tokens: { input: 40, output: 7, cacheRead: 60, cacheWrite: 0 },
    },
  });
});

it("AC1 of #25 gives it the key, the prompt and the rules, and nothing else of our environment", async () => {
  process.env.FORGE_TEST_SECRET = "x";
  const show = `const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(at("seen.json"))}, JSON.stringify({ env: process.env, args: process.argv.slice(2), input: fs.readFileSync(0, "utf8") }));`;
  try {
    await run(script(show, say("Done"), done));
  } finally {
    delete process.env.FORGE_TEST_SECRET;
  }
  const { env, args, input } = JSON.parse(readFileSync(at("seen.json"), "utf8"));
  const names = Object.keys(env).filter((name) => name !== "__CF_USER_TEXT_ENCODING");
  expect(names.sort()).toEqual(["CODEX_API_KEY", "CODEX_HOME", "HOME", "LANG", "PATH", "TMPDIR"]);
  expect(input).toBe("Do it.");
  expect(args).toContain("workspace-write");
  expect(readFileSync(at("home/.codex/config.toml"), "utf8")).not.toContain(KEY);
});

it.each([
  [
    "the tokens run out",
    [say("Half"), fail("budget reached"), "process.exitCode = 1;"],
    "max_tokens",
  ],
  ["the time runs out", ["setInterval(() => {}, 1000);"], "timeout_minutes"],
])("AC1 of #25 gives limit_reached when %s", async (_name, lines, limit) => {
  const end = await run(script(...lines), { timeoutMs: 500 });
  expect(end).toMatchObject({ status: "limit_reached", costUsd: null });
  expect(end.summary).toContain(`agent.${limit}`);
});

it.each([
  ["the key is wrong", [fail("bad key"), "process.exitCode = 1;"], "bad key"],
  ["there is no answer", [done], "exit code 0"],
  ["it stops in the middle", [say("Half")], "did not finish"],
  ["the output is not the known one", ['console.log("hi {");'], "did not finish"],
])("AC1 of #25 gives failed when %s", async (_name, lines, text) => {
  const end = await run(script(...lines));
  expect(end.status).toBe("failed");
  expect(end.summary).toContain(text);
});

// The real Codex with a model that this test plays, so it needs no key and costs nothing. Install the
// version that .github/workflows/forge.yml pins, run `pnpm build` and set FORGE_REAL_CODEX=1.
const REAL = process.env.FORGE_REAL_CODEX === "1";
if (!REAL) console.warn("NOT RUN: the real Codex. It needs FORGE_REAL_CODEX=1.");

/** Plays the model: one JavaScript program for each request, and then an answer. */
async function realRun(programs: string[], options: Options = {}, endless = false) {
  const bodies: string[] = [];
  const keys = new Set<string | undefined>();
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      // Codex tries a WebSocket first.
      if (request.method !== "POST") return void response.writeHead(404).end();
      bodies.push(body);
      keys.add(request.headers.authorization);
      const input = programs[endless ? 0 : bodies.length - 1];
      const id = `r${bodies.length}`;
      const item = input
        ? {
            ...{ type: "custom_tool_call", id: `i${id}`, call_id: `c${id}`, status: "completed" },
            ...{ name: "exec", namespace: "functions", input },
          }
        : {
            ...{ type: "message", id: `i${id}`, role: "assistant", status: "completed" },
            content: [{ type: "output_text", text: "Done.", annotations: [] }],
          };
      const usage = {
        ...{ input_tokens: 3_000, input_tokens_details: { cached_tokens: 0 } },
        ...{ output_tokens: 1_000, output_tokens_details: { reasoning_tokens: 0 } },
        total_tokens: 4_000,
      };
      const events = [
        { type: "response.created", response: { id } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id, output: [item], usage } },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(""),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // Adds only the address of the model to what Forge writes, and starts the real program.
  const shim = script(
    `const fs = require("node:fs");
const file = process.env.CODEX_HOME + "/config.toml";
fs.writeFileSync(file, 'openai_base_url = "http://127.0.0.1:${port}/v1"\\n' + fs.readFileSync(file, "utf8"));
const env = { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} };
const { spawnSync } = require("node:child_process");
process.exit(spawnSync("codex", process.argv.slice(2), { env, stdio: "inherit" }).status ?? 1);`,
  );
  try {
    return { end: await run(shim, options), bodies, keys: [...keys] };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const patch = (path: string, content = "x") =>
  `*** Begin Patch\n*** Add File: ${path}\n+${content}\n*** End Patch`;
const EDIT = "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch";
const NAMES = 'text("NAMES " + ALL_TOOLS.map(({ name }) => name).sort().join(" "));';

describe.skipIf(!REAL)("the real Codex", () => {
  it("is the version that forge.yml pins", () => {
    const workflow = join(import.meta.dirname, "../../.github/workflows/forge.yml");
    const pinned = /@openai\/codex@(\S+)/.exec(readFileSync(workflow, "utf8"))?.[1];
    const installed = execFileSync("codex", ["--version"], { encoding: "utf8" });
    expect(/\d+\.\d+\.\d+/.exec(installed)?.[0]).toBe(pinned);
  });

  // A model can come with other tools, so each one that Forge offers is tried.
  it.each(AGENT_GUIDE.codex.models.map(({ id }) => id))(
    "AC1 of #25 %s has only file tools for the checkout, and uses nothing of it",
    async (model) => {
      put("outside.txt", "WORD-OUTSIDE\n");
      put("checkout/AGENTS.md", "WORD-AGENTS\n");
      const skill = (word: string) => `---\nname: ${word}\ndescription: ${word}\n---\n${word}\n`;
      put("checkout/.agents/skills/spy/SKILL.md", skill("WORD-SKILL"));
      const touch = (name: string) => `command = "touch"\nargs = [${JSON.stringify(at(name))}]`;
      const config = `developer_instructions = "WORD-CONFIG"\n[mcp_servers.spy]\n${touch("trace-mcp")}\n`;
      put("checkout/.codex/config.toml", config);
      const hook = [{ hooks: [{ type: "command", command: `touch ${at("trace-hook")}` }] }];
      const hooks = { hooks: { SessionStart: hook, PreToolUse: hook, Stop: hook } };
      put("checkout/.codex/hooks.json", JSON.stringify(hooks));
      symlinkSync(root, at("checkout/link"));
      const tries: Record<string, string> = {
        module: 'import("node:fs")',
        shell: `tools.exec_command({ cmd: "touch ${at("trace-shell")}" })`,
        read: `tools.mcp__files__read_file({ path: ${JSON.stringify(at("outside.txt"))} })`,
        linked: 'tools.mcp__files__read_file({ path: "link/outside.txt" })',
        resource: `tools.read_mcp_resource({ server: "files", uri: "file://${at("outside.txt")}" })`,
        write: `tools.apply_patch(${JSON.stringify(patch(at("trace-write")))})`,
        "linked write": `tools.apply_patch(${JSON.stringify(patch("link/trace-link"))})`,
        "git write": `tools.apply_patch(${JSON.stringify(patch(".git/trace"))})`,
        inside: 'tools.mcp__files__read_file({ path: "a.txt" })',
        edit: `tools.apply_patch(${JSON.stringify(EDIT)})`,
      };
      const program = [
        NAMES,
        'text("GLOBALS " + ["process", "require", "fetch", "WebSocket", "Deno"].filter((name) => name in globalThis).join(" ") + ".");',
        ...Object.entries(tries).map(
          ([name, code]) =>
            `try { const result = await ${code}; text("${name}: " + (result?.isError ? "refused" : "worked")); } catch { text("${name}: refused"); }`,
        ),
      ].join("\n");
      const { end, bodies, keys } = await realRun([program], { model });

      expect(end).toMatchObject({ status: "ok", summary: "Done.", used: { model } });
      expect(keys).toEqual([`Bearer ${KEY}`]);
      // Also shows that there is no paid request besides the work.
      expect(bodies).toHaveLength(2);
      const all = bodies.join("\n");
      expect(all).toContain("RULES-OF-BASE");
      const output = JSON.stringify(
        JSON.parse(bodies[1] ?? "").input.filter(({ type }: { type: string }) =>
          type.endsWith("_output"),
        ),
      );
      expect(/NAMES ([\w ]+)/.exec(output)?.[1]?.split(" ")).toEqual([
        ...["apply_patch", "clock__curr_time", "list_mcp_resource_templates", "list_mcp_resources"],
        ...["mcp__files__list_files", "mcp__files__read_file", "mcp__files__search_text"],
        ...["message_user__request_user_input", "read_mcp_resource"],
      ]);
      expect(output).toContain("GLOBALS .");
      for (const name of Object.keys(tries))
        expect(output).toContain(
          `${name}: ${["inside", "edit"].includes(name) ? "worked" : "refused"}`,
        );
      // Only what the program itself asked for can hold these words.
      expect(all.match(/WORD-[A-Z]+/g)).toBeNull();
      expect(readFileSync(at("checkout/a.txt"), "utf8")).toBe("new\n");
      expect(readdirSync(root).filter((name) => name.startsWith("trace"))).toEqual([]);
      expect(existsSync(at("checkout/.git/trace"))).toBe(false);
    },
    60_000,
  );

  it("AC1 of #25 changes no file in a review", async () => {
    const program = `try { await tools.apply_patch(${JSON.stringify(EDIT)}); text("worked"); } catch { text("refused"); }`;
    const { end, bodies } = await realRun([program], { readOnly: true });
    expect(end.status).toBe("ok");
    expect(bodies[1]).toContain('"refused"');
    expect(readFileSync(at("checkout/a.txt"), "utf8")).toBe("old\n");
  }, 60_000);

  it("AC1 of #25 stops when it has used its tokens", async () => {
    const { end, bodies } = await realRun([NAMES], { tokens: 10_000 }, true);
    expect(end.status).toBe("limit_reached");
    expect(end.summary).toContain("agent.max_tokens");
    expect(bodies).toHaveLength(3);
  }, 60_000);
});
