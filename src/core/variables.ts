import { z } from "zod";

/** The files with the MCP servers of each program, and where the servers are in them. */
export const MCP_FILES = {
  ".mcp.json": ["mcpServers"],
  ".vscode/mcp.json": ["servers"],
  ".github/mcp.json": ["mcpServers"],
  "opencode.json": ["mcp", "servers"],
} as const;

const recordSchema = z.record(z.string(), z.unknown());
// Such as ${NAME}, ${env:NAME} and {env:NAME}. One with a value after ":-" works without it.
const VARIABLE = /\$\{(?:env:)?([A-Z][A-Z0-9_]*)\}|\{env:([A-Z][A-Z0-9_]*)\}/g;

/** The variables that the MCP servers in a file need from a computer, each with its servers. */
export function variablesIn(path: keyof typeof MCP_FILES, text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let servers: unknown;
  try {
    servers = JSON.parse(text);
    for (const key of MCP_FILES[path]) servers = recordSchema.parse(servers)[key];
  } catch {
    // The program that reads the file says what is wrong with it.
    return found;
  }
  for (const [server, value] of Object.entries(recordSchema.safeParse(servers).data ?? {})) {
    for (const [, one, other] of JSON.stringify(value).matchAll(VARIABLE)) {
      const name = one ?? other ?? "";
      found.set(name, [...new Set([...(found.get(name) ?? []), server])]);
    }
  }
  return found;
}
