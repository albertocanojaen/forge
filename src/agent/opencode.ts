import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";
import { type AgentOptions, runProgram } from "./program.js";

type Limits = Extract<Config["agent"], { runtime: "opencode" }>;

const KEY = "OPENCODE_API_KEY";
const READ = ["read", "glob", "grep"];
const CHANGE = ["edit", "write", "patch"];
const allow = (action: string) => ({ action, resource: "*", effect: "allow" });
const deny = (action: string) => ({ action, resource: "*", effect: "deny" });

/** Runs OpenCode once, with a server of its own. All its config is in a home folder without a past. */
export async function runOpenCode(options: AgentOptions<Limits>): Promise<AgentExit> {
  const { limits, checkout, home } = options;
  const config = join(home, ".config/opencode");
  mkdirSync(config, { recursive: true });
  const tools = options.readOnly ? READ : [...READ, ...CHANGE];
  const [provider = ""] = limits.model.split("/");
  const settings = {
    // Its other tools can change sessions and worktrees, also when every permission is denied.
    plugins: [
      "-opencode.tools",
      "-opencode.tool.*",
      ...tools.map((name) => `opencode.tool.${name}`),
    ],
    providers: { [provider]: { settings: { apiKey: `{env:${KEY}}` } } },
    agents: {
      forge: {
        mode: "primary",
        // One more than allowed, because on its last step OpenCode takes away the tools. So a run
        // that needs this step did not finish its work.
        steps: limits.max_steps + 1,
        // The last rule that matches counts. "edit" is also for "write" and "patch". Files outside the
        // checkout need another action, "external_directory", so they stay denied.
        permissions: [deny("*"), ...(options.readOnly ? READ : [...READ, "edit"]).map(allow)],
      },
    },
    formatter: false,
    share: "disabled",
    snapshots: false,
    update: "disable",
  };
  writeFileSync(join(config, "opencode.json"), JSON.stringify(settings));
  // Not in the settings, where OpenCode would replace every "{file:path}" and "{env:NAME}".
  writeFileSync(join(config, "AGENTS.md"), readFileSync(options.instructionsFile));

  const args = [
    "run",
    // Not a server that already runs, which has other settings.
    "--standalone",
    ...["--agent=forge", `--model=${limits.model}`, "--format=json"],
    // Without a title, OpenCode pays the model to think of one.
    "--title=Forge",
  ];
  const env = {
    // Nothing from the config, plugins, agents, skills, MCP servers or AGENTS.md of the checkout.
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    [KEY]: options.modelKey,
  };
  const restore = hideInstructions(checkout, join(home, "hidden"));
  try {
    // It prints the text of every file that it reads, more than once.
    const program = { name: "OpenCode", command: "opencode", args, env, maxOutput: 100_000_000 };
    return await runProgram(program, options);
  } finally {
    restore();
  }
}

/**
 * Takes the AGENTS.md files of the subfolders out of the checkout, because OpenCode follows them
 * when it reads a file next to them, and has no switch for that. Gives the way to put them back.
 */
function hideInstructions(checkout: string, hidden: string): () => void {
  const paths = readdirSync(checkout, { recursive: true, encoding: "utf8" }).filter((path) =>
    /^(?!\.git\/).*\/AGENTS\.md$/.test(path),
  );
  const move = (from: string, to: string) => {
    // What the agent may have put there. These files are protected.
    rmSync(to, { recursive: true, force: true });
    mkdirSync(dirname(to), { recursive: true });
    // Not a rename, because the folders can be on different disks.
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true });
  };
  for (const path of paths) move(join(checkout, path), join(hidden, path));
  return () => {
    for (const path of paths) move(join(hidden, path), join(checkout, path));
  };
}
