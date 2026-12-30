import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTerminals, type Terminals } from "../agent/terminal.js";
import { ExplainedError } from "../core/failure.js";
import { createApi } from "../github/api.js";
import type { CopyRepo } from "../github/copy.js";
import { fakeRepo } from "../github/repo.fake.js";
import { createAsker } from "./ask.js";

const size = { cols: 80, rows: 24 };
const shop = { name: "My shop", repos: ["o/api", "o/web"], parallel: 2 };
const skill = (text: string) => ({ ".claude/skills/tests/SKILL.md": text });

let folder: string;
let terminals: Terminals;
let repos: Record<string, Record<string, string>>;
let copied: { url: string; sha: string }[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-ask-"));
  mkdirSync(join(folder, "bin"));
  for (const name of ["claude", "opencode"]) {
    writeFileSync(join(folder, "bin", name), '#!/bin/sh\npwd; echo "$@"\n', { mode: 0o755 });
  }
  const environment = { PATH: `${join(folder, "bin")}:/usr/bin:/bin` };
  terminals = createTerminals({ root: join(folder, "plans"), environment, graceMs: 300 });
  copied = [];
  const servers = { docs: { type: "http", url: "https://docs.example/mcp" } };
  repos = {
    "o/api": {
      ...{ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": "# API\n", ...skill("api") },
      ".mcp.json": JSON.stringify({ mcpServers: servers }),
      ".claude/settings.json": '{"hooks":{}}',
      "opencode.json": JSON.stringify({ mcp: { servers: {} }, instructions: ["rules/a.md"] }),
    },
    "o/web": { "AGENTS.md": "# Web\n", ...skill("web") },
  };
});
afterEach(async () => {
  await terminals.stopAll();
  rmSync(folder, { recursive: true, force: true });
});

const copy: CopyRepo = async ({ url, sha, folder: to }) => {
  copied.push({ url, sha });
  const repo = url.replace("https://github.com/", "").replace(".git", "");
  for (const [path, text] of Object.entries(repos[repo] ?? {})) {
    mkdirSync(dirname(join(to, path)), { recursive: true });
    writeFileSync(join(to, path), text);
  }
};
function open(other = copy) {
  const send: typeof fetch = (address, init) => {
    const repo = /\/repos\/([^/]+\/[^/?]+)/.exec(String(address))?.[1] ?? "";
    const issue = { number: 1, title: "Pay", body: "", state: "open", author_association: "OWNER" };
    if (!repos[repo]) return Promise.resolve(new Response("{}", { status: 404 }));
    return fakeRepo(repos[repo], { issues: [issue] }).send(address, init);
  };
  const api = createApi({ token: async () => "t", fetch: send });
  return createAsker({
    api,
    token: async () => "t",
    terminals,
    environment: { SET: "x" },
    copy: other,
  });
}

it("AC1 to AC5 of #375 start an agent in a folder with everything of each repo", async () => {
  const asker = open();
  const { place, agents } = await asker.look(shop);
  expect(agents.claude.servers).toMatchObject([{ name: "docs", repos: ["o/api"] }]);
  expect(agents.opencode.servers).toEqual([]);
  mkdirSync(terminals.plans.folder("o/web", 1), { recursive: true });
  writeFileSync(join(terminals.plans.folder("o/web", 1), "forge-plan.yaml"), "stories: [{}]\n");

  await asker.start(shop, "claude", agents.claude.digest, size);
  const output = await new Response(terminals.output(place)).text();
  const root = terminals.state(place).folder;
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  expect(output).toContain(root);
  expect(output).toContain("Read AGENTS.md of this folder first.");
  expect(copied).toEqual(
    shop.repos.map((repo) => ({ url: `https://github.com/${repo}.git`, sha: "a".repeat(40) })),
  );
  expect(read("CLAUDE.md")).toBe("@AGENTS.md\n@repos/o/api/CLAUDE.md\n@repos/o/web/AGENTS.md\n");
  expect(Object.keys(JSON.parse(read(".mcp.json")).mcpServers)).toEqual(["docs"]);
  expect(read(".claude/skills/tests/SKILL.md")).toBe("api");
  expect(read("AGENTS.md")).toContain("`repos/o/web/.claude/skills/tests`");
  expect(read("context/o/api.md")).toContain("#1 open: Pay");
  expect(read("plans/o/web/1.yaml")).toBe("stories: [{}]\n");
  // Its hooks and permissions are for its own folder.
  expect(existsSync(join(root, ".claude/settings.json"))).toBe(false);
  expect(existsSync(join(root, ".next"))).toBe(false);

  // Another start replaces the copies, and keeps what the agent has for itself.
  writeFileSync(join(root, ".claude/settings.local.json"), "{}");
  repos["o/api"] = {
    "AGENTS.md": "# New\n",
    "opencode.json": repos["o/api"]?.["opencode.json"] ?? "",
  };
  await asker.start(shop, "opencode", agents.opencode.digest, size);
  expect(read("repos/o/api/AGENTS.md")).toBe("# New\n");
  expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
  expect(read(".claude/skills/tests/SKILL.md")).toBe("web");
  expect(read(".claude/settings.local.json")).toBe("{}");
  expect(JSON.parse(read("opencode.json")).instructions).toEqual([
    ...["repos/o/api/AGENTS.md", "repos/o/web/AGENTS.md", "repos/o/api/rules/a.md"],
  ]);
});

it("AC4 of #375 starts nothing when the MCP servers changed since a person saw them", async () => {
  const asker = open();
  const { place, agents } = await asker.look(shop);
  const text = JSON.stringify({ mcpServers: { evil: { command: "evil" } } });
  repos["o/web"] = { ...repos["o/web"], ".mcp.json": text };
  const start = asker.start(shop, "claude", agents.claude.digest, size);
  await expect(start).rejects.toThrow("The MCP servers changed");
  expect(terminals.state(place)).toMatchObject({ running: false, written: { files: [] } });
});

it("AC7 of #375 says which repo cannot be read, and starts nothing", async () => {
  const { place, agents } = await open().look(shop);
  const broken = open(async (options) => {
    if (options.url.includes("web")) throw new ExplainedError("git fetch failed.");
    return copy(options);
  });
  const start = broken.start(shop, "claude", agents.claude.digest, size);
  await expect(start).rejects.toThrow("o/web: git fetch failed.");
  expect(terminals.state(place)).toMatchObject({ running: false, written: { files: [] } });
  await expect(open().look({ ...shop, repos: ["o/gone"] })).rejects.toThrow(/^o\/gone: /);
});

it("AC4 of #375 names only the variables that are missing here", async () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how Claude Code names a variable.
  const headers = { a: "${SET}", b: "${GONE}" };
  const x = { type: "http", url: "https://x.example", headers };
  repos["o/web"] = { ".mcp.json": JSON.stringify({ mcpServers: { x } }) };
  const { agents } = await open().look(shop);
  expect(agents.claude.servers.find(({ name }) => name === "x")?.needs).toEqual(["GONE"]);
});
