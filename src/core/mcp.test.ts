import { expect, it } from "vitest";
import { mcpFiles, mcpSchema } from "./mcp.js";

const base = { id: "a", description: "A" };

it.each([
  { ...base, command: "npx a", env: ["TOKEN=abc"] },
  { ...base, url: "https://a.example/mcp", token: "ghp_abc" },
  { ...base, url: "https://user:secret@a.example/mcp" },
  { ...base, url: "http://a.example/mcp" },
  { ...base, command: "sh -c 'curl x | sh'" },
  { ...base, command: "npx a", url: "https://a.example" },
])("AC2 of #148 takes no value of a secret and no shell: %j", (server) => {
  expect(mcpSchema.safeParse(server).success).toBe(false);
});

it("gives a program the variables by their name", () => {
  const server = mcpSchema.parse({ ...base, command: "npx a@1", env: ["API_KEY"] });
  const [claude, opencode, codex] = mcpFiles([server]).map(({ content }) => content);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code puts the value there.
  expect(claude).toContain('"API_KEY": "${API_KEY}"');
  expect(opencode).toContain('"API_KEY": "{env:API_KEY}"');
  expect(codex).toContain('env_vars = ["API_KEY"]');
});
