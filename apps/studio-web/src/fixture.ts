import type { Check } from "./health/health.js";
import type { Studio, Workspace } from "./studio.js";

// The sample data of the screens in design/forge-ui-kit, until there is a server.

const workspaces: Workspace[] = [
  {
    id: "tea-shop",
    sprint: { number: 1, done: 1, total: 3 },
    sessions: [
      { issue: 12, title: "Add a tea to the cart", state: "needs-you" },
      { issue: 11, title: "Show the teas with their price", state: "merged", when: "yesterday" },
    ],
  },
  { id: "forge", sprint: null, sessions: [] },
];

const checks: Check[] = [
  {
    id: "mcp.env-missing",
    area: "MCP",
    status: "fail",
    message: "`github` has no token",
    fix: {
      text: "Add `GITHUB_MCP_TOKEN` to the keychain of this computer.",
      actions: [{ label: "Add the token", opens: "mcp" }],
    },
  },
  {
    id: "sync.edited",
    area: "Sync",
    status: "fail",
    message: "`.codex/config.toml` was edited by hand",
    fix: {
      text: "Move the edit into `forge.yml`, or go back to what Forge wrote.",
      actions: [{ label: "Keep the edit" }, { label: "Go back" }],
    },
  },
  {
    id: "context.missing-path",
    area: "Context",
    status: "warn",
    message: "`AGENTS.md` names a script that does not exist",
    fix: { text: "Line 41 says `scripts/seed.ts`.", actions: [{ label: "Fix line 41" }] },
  },
  {
    id: "toolchain.versions",
    area: "Toolchain",
    status: "pass",
    message: "Node 24, pnpm, git, Claude Code and Codex",
  },
  {
    id: "security.static",
    area: "Security",
    status: "pass",
    message: "No secrets in tracked files, workflow pinned",
  },
];

export const fixture: Studio = {
  workspaces: async () => workspaces,
  health: async (workspace) =>
    workspace === "tea-shop" ? { ranAt: new Date(Date.now() - 2 * 60_000), checks } : null,
  tabs: async (workspace) =>
    workspace === "tea-shop"
      ? [
          { id: "12", title: "Add a tea to the cart", to: "/w/tea-shop/s/12", needsYou: true },
          {
            id: "reviewer",
            title: "Reviewer prompt, version 4",
            to: "/w/tea-shop/harness/roles/reviewer",
          },
        ]
      : [],
};
