import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ConnectionAgent, type Connections, createConnections } from "./connections.js";

let folder: string;
let connections: Connections;
const open = (timeoutMs?: number) =>
  createConnections({
    environment: { PATH: `${folder}:/usr/bin:/bin`, HOME: folder },
    ...(timeoutMs && { timeoutMs }),
  });
/** An agent whose `case` knows the words after "mcp", and writes each call in a file. */
const agent = (id: ConnectionAgent, cases: string) =>
  writeFileSync(
    join(folder, id),
    `#!/bin/bash\ncd "$(dirname "$0")"\necho "$*" >> calls\ncase "$2" in\n${cases}\nesac\n`,
    { mode: 0o755 },
  );
const calls = () => readFileSync(join(folder, "calls"), "utf8").trim().split("\n");
const codex = (status: string) => `list) echo '[{"name":"notion","auth_status":"${status}"}]';;`;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-connections-"));
  connections = open();
});
afterEach(() => {
  connections.stopAll();
  rmSync(folder, { recursive: true });
});

it.each([
  [codex("o_auth"), "connected"],
  [codex("not_logged_in"), "login"],
  [codex("unsupported"), "unknown"],
  ["list) echo '[]';;", "missing"],
  ["list) echo 'no JSON';;", "unknown"],
  ["list) exit 2;;", "unknown"],
])("AC1 reads what Codex says: %s", async (cases, state) => {
  agent("codex", cases);
  expect(await connections.list()).toEqual([{ agent: "codex", name: "Codex", state }]);
});

it.each([
  ["get) echo '  Status: ✔ Connected';;", "connected"],
  ["get) echo '  Status: ! Needs authentication';;", "login"],
  [`get) echo 'No MCP server named "notion".' >&2; exit 1;;`, "missing"],
  ["get) echo '  Status: ✘ Failed to connect';;", "unknown"],
])("AC1 reads what Claude Code says: %s", async (cases, state) => {
  agent("claude", cases);
  expect(await connections.list()).toEqual([{ agent: "claude", name: "Claude Code", state }]);
});

it("AC1 has no agent that is not installed, and AC2 does not start it", async () => {
  expect(await connections.list()).toEqual([]);
  await expect(connections.connect("codex")).rejects.toThrow("Codex is not installed");
});

it("AC2 adds the server for Claude Code, gives the page and sees the approval", async () => {
  const address = "https://mcp.notion.com/authorize?state=1";
  agent(
    "claude",
    `get) if [ -f approved ]; then echo 'Status: ✔ Connected'; else echo 'No MCP server' >&2; exit 1; fi;;
add) ;;
login) [ -t 0 ] || exit 1
  printf 'https://evil.example/x \\e]8;;${address}\\a\\e[94m${address}\\e[39m\\e]8;;\\a\\r\\n'
  until [ -f approved ]; do sleep 0.05; done;;`,
  );
  await connections.connect("claude");
  await vi.waitFor(async () =>
    expect(await connections.list()).toEqual([
      { agent: "claude", name: "Claude Code", state: "login", login: { url: address } },
    ]),
  );
  await connections.connect("claude");
  writeFileSync(join(folder, "approved"), "");
  await vi.waitFor(async () =>
    expect(await connections.list()).toEqual([
      { agent: "claude", name: "Claude Code", state: "connected" },
    ]),
  );
  const own = calls().filter((line) => !line.startsWith("mcp get"));
  expect(own).toEqual([
    "mcp add --scope user --transport http notion https://mcp.notion.com/mcp",
    "mcp login notion",
  ]);
});

it("AC2 adds the server for Codex, which logs in with the same command", async () => {
  agent("codex", "list) echo '[]';;\nadd) touch added;;");
  await connections.connect("codex");
  await vi.waitFor(() => expect(existsSync(join(folder, "added"))).toBe(true));
  expect(calls()).toEqual(["mcp list --json", "mcp add notion --url https://mcp.notion.com/mcp"]);
});

it("AC2 changes nothing when the agent is connected or uses Notion in another way", async () => {
  agent("codex", codex("o_auth"));
  await connections.connect("codex");
  agent("codex", codex("unsupported"));
  await expect(connections.connect("codex")).rejects.toThrow("codex mcp list");
  expect(calls()).toEqual(["mcp list --json", "mcp list --json"]);
});

it("AC3 AC4 says that a login failed, without what the agent printed", async () => {
  agent("codex", `${codex("not_logged_in")}\nlogin) echo a-secret; exit 1;;`);
  await connections.connect("codex");
  await vi.waitFor(async () => {
    const [one] = await connections.list();
    expect(one?.problem).toContain("The login did not work. Press Connect");
    expect(JSON.stringify(one)).not.toContain("a-secret");
  });
});

it("AC3 ends a login that nobody approves, and lets the person try again", async () => {
  connections = open(200);
  agent("codex", `${codex("not_logged_in")}\nlogin) exec sleep 30;;`);
  await connections.connect("codex");
  await vi.waitFor(async () =>
    expect((await connections.list())[0]?.problem).toContain("Nobody approved the login in time"),
  );
  await connections.connect("codex");
  expect((await connections.list())[0]).toMatchObject({ login: {} });
});
