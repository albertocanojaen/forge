import { expect, it } from "vitest";
import { mcpFiles } from "./mcp.js";
import { variablesIn } from "./variables.js";

it("finds the variables in the files that Forge writes", () => {
  const files = mcpFiles([
    { id: "github", description: "d", url: "https://x.test/mcp", token: "GITHUB_MCP_TOKEN" },
    { id: "docs", description: "d", command: "npx docs@1", env: ["DOCS_KEY", "GITHUB_MCP_TOKEN"] },
    { id: "open", description: "d", url: "https://y.test/mcp" },
  ]);
  for (const path of [".mcp.json", "opencode.json"] as const) {
    const text = files.find((one) => one.path === path)?.content ?? "";
    expect([...variablesIn(path, text)]).toEqual([
      ["GITHUB_MCP_TOKEN", ["github", "docs"]],
      ["DOCS_KEY", ["docs"]],
    ]);
  }
});

it("reads the form of VS Code, and leaves out what has a value or is not valid", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a program puts the value there.
  const text = '{ "servers": { "a": { "env": { "X": "${env:KEY}", "Y": "${HOST:-local}" } } } }';
  expect([...variablesIn(".vscode/mcp.json", text)]).toEqual([["KEY", ["a"]]]);
  for (const bad of ["{", "[]", '{ "mcpServers": 3 }']) {
    expect(variablesIn(".mcp.json", bad).size).toBe(0);
  }
});
