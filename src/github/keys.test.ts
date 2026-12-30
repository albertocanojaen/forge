import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { readKeys } from "./keys.js";
import { fakeRepo } from "./repo.fake.js";

const files = {
  "forge.yml": "agent: { runtime: copilot }\n",
  ".mcp.json": JSON.stringify({ mcpServers: { github: { token: `\${GITHUB_MCP_TOKEN}` } } }),
  "opencode.json": '{ "mcp": { "servers": { "docs": { "headers": { "A": "{env:DOCS}" } } } } }',
};
const read = (answers: Record<string, unknown>) => {
  const { send, writes } = fakeRepo(files, answers);
  const api = createApi({ token: async () => "t", fetch: send });
  return { keys: readKeys(api, "o/r", (name) => name === "DOCS"), writes };
};

it("says which keys are there, on GitHub and on this computer, and never a value", async () => {
  const secrets = [{ name: "COPILOT_GITHUB_TOKEN", value: "sk-secret" }];
  const { keys, writes } = read({ "actions/secrets": { secrets } });
  expect(await keys).toEqual({
    github: [
      expect.objectContaining({ name: "COPILOT_GITHUB_TOKEN", state: "set" }),
      expect.objectContaining({ name: "FORGE_PROJECT_TOKEN", state: "missing", optional: true }),
    ],
    computer: [
      { name: "GITHUB_MCP_TOKEN", state: "missing", use: "MCP server: github" },
      { name: "DOCS", state: "set", use: "MCP server: docs" },
    ],
  });
  expect(JSON.stringify(await keys)).not.toContain("sk-secret");
  expect(writes).toEqual([]);
});

it("says that it cannot see the secrets", async () => {
  const { github } = await read({ "actions/secrets": 403 }).keys;
  expect(github.map(({ state }) => state)).toEqual(["unknown", "unknown"]);
});

it("says which key an agent needs that forge.yml does not have yet", async () => {
  const { send } = fakeRepo({ "forge.yml": "" }, { "actions/secrets": { secrets: [] } });
  const api = createApi({ token: async () => "t", fetch: send });
  const [key] = (await readKeys(api, "o/r", () => false, "copilot")).github;
  expect(key).toMatchObject({ name: "COPILOT_GITHUB_TOKEN", state: "missing" });
});
