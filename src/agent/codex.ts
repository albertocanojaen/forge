import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";
import { FILE_TOOLS } from "./file-tools.js";
import { type AgentOptions, runProgram } from "./program.js";

type Limits = Extract<Config["agent"], { runtime: "codex" }>;

/** All that is on by default and can start a program, reach the web or load more tools. */
const OFF = [
  ...["shell_tool", "shell_snapshot", "unified_exec", "view_image"],
  ...["hooks", "plugins", "remote_plugin", "plugin_sharing", "apps", "skill_search"],
  ...["skill_mcp_dependency_install", "goals", "sleep_tool", "image_generation"],
  ...["browser_use", "browser_use_external", "in_app_browser", "computer_use", "daemon_auto_start"],
];
/** Else the model has to search for the tools of Forge first. */
const DEFER = "tool_search_always_defer_mcp_tools";
/** Built from this file, also when a test runs the source. */
const TOOLS_FILE = fileURLToPath(new URL("../../dist/agent/file-tools.js", import.meta.url));

/**
 * Runs Codex once. It has no shell: it reads with the tools of Forge, and changes files with its own
 * `apply_patch`, inside its sandbox. All its config is in a home folder without a past.
 */
export function runCodex(options: AgentOptions<Limits>): Promise<AgentExit> {
  const { limits, checkout, home } = options;
  const folder = join(home, ".codex");
  mkdirSync(folder);
  writeFileSync(join(folder, "config.toml"), configOf(options));
  const args = [
    ...["exec", "--json", "--ephemeral", "--ignore-rules", "--strict-config"],
    ...["--sandbox", options.readOnly ? "read-only" : "workspace-write"],
    ...["--cd", checkout, `--model=${limits.model}`],
    // The prompt comes from the input.
    "-",
  ];
  const env = { CODEX_HOME: folder, CODEX_API_KEY: options.modelKey };
  return runProgram({ name: "Codex", command: "codex", args, env }, options);
}

function configOf({ limits, checkout, instructionsFile }: AgentOptions<Limits>): string {
  const most = limits.max_tokens;
  return `approval_policy = "never"
web_search = "disabled"
check_for_update_on_startup = false
suppress_unstable_features_warning = true
# No AGENTS.md of the checkout. The one of the base commit is in the next line.
project_doc_max_bytes = 0
developer_instructions = ${toml(readFileSync(instructionsFile, "utf8"))}

[analytics]
enabled = false

[agents]
enabled = false

[history]
persistence = "none"

[skills]
include_instructions = false
bundled = { enabled = false }

[sandbox_workspace_write]
network_access = false
exclude_slash_tmp = true
exclude_tmpdir_env_var = true

# No config, hooks or rules of the checkout.
[projects.${toml(checkout)}]
trust_level = "untrusted"

[features]
${[...OFF, DEFER].map((name) => `${name} = false`).join("\n")}

[features.rollout_budget]
enabled = true
limit_tokens = ${most}
reminder_at_remaining_tokens = [${Math.max(1, Math.floor(most / 10))}]

[mcp_servers.files]
command = ${toml(process.execPath)}
args = [${toml(TOOLS_FILE)}, ${toml(checkout)}]
required = true
enabled_tools = [${FILE_TOOLS.map(toml).join(", ")}]
default_tools_approval_mode = "approve"
`;
}

/** A string of TOML. It has the escapes of JSON, and does not allow the character DEL. */
const toml = (value: string) => JSON.stringify(value).replaceAll("\u007f", "\\u007f");
