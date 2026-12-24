import { Button } from "../src/components/button.js";
import { Section } from "../src/components/parts.js";
import { HealthView } from "../src/health/health-view.js";

/** These two have no command in Forge yet, so the real screen does not have them. */
const SLOW = [
  { name: "Live", does: "Starts each server, tries the model key and reads the board." },
  { name: "Deep", does: "Runs install, test and start in the sandbox. Takes a few minutes." },
];

export const Health = () => (
  <HealthView
    title="Two things need a fix"
    intro="Until then, Claude Code, Codex and the runs of Forge do not behave the same for everyone on this repo."
    action={<Button variant="main">Check again</Button>}
    foot="Same as `forge doctor` in the terminal. Last run 2 minutes ago."
    checks={[
      {
        id: "mcp",
        area: "MCP",
        state: "failed",
        message: "`github` has no token",
        fix: "Add `GITHUB_MCP_TOKEN` to the keychain of this computer.",
        actions: <Button>Add the token</Button>,
      },
      {
        id: "sync",
        area: "Sync",
        state: "failed",
        message: "`.codex/config.toml` was edited by hand",
        fix: "Move the edit into `forge.yml`, or go back to what Forge wrote.",
        actions: (
          <>
            <Button>Keep the edit</Button>
            <Button>Go back</Button>
          </>
        ),
      },
      {
        id: "context",
        area: "Context",
        state: "warning",
        message: "`AGENTS.md` names a script that does not exist",
        fix: "Line 41 says `scripts/seed.ts`.",
        actions: <Button>Fix line 41</Button>,
      },
      {
        id: "toolchain",
        area: "Toolchain",
        state: "passed",
        message: "Node 24, pnpm, git, Claude Code and Codex",
      },
      {
        id: "security",
        area: "Security",
        state: "passed",
        message: "No secrets in tracked files, workflow pinned",
      },
    ]}
  >
    <Section title="Checks that take longer">
      <div className="flex gap-4">
        {SLOW.map(({ name, does }) => (
          <div
            key={name}
            className="flex flex-1 flex-col items-start border border-line px-5 py-[18px]"
          >
            <strong className="text-[15px] font-[650]">{name}</strong>
            <span className="mt-0.5 mb-3.5 text-quiet">{does}</span>
            <Button>Run {name.toLowerCase()} checks</Button>
          </div>
        ))}
      </div>
    </Section>
  </HealthView>
);
