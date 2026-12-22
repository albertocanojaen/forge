import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";
import { type AgentOptions, runProgram } from "./program.js";

type Limits = Extract<Config["agent"], { runtime: "copilot" }>;

/** What GitHub documents as the most that the instructions of a custom agent can be. */
const MAX_INSTRUCTIONS = 30_000;

/**
 * Runs GitHub Copilot CLI once. Never pass `--trust-folder`, `--allow-all` or `--add-dir`: only a
 * folder without trust keeps the hooks, MCP servers, plugins and extensions of the checkout off.
 */
export async function runCopilot(options: AgentOptions<Limits>): Promise<AgentExit> {
  const { limits, checkout } = options;
  const config = join(options.home, "copilot");
  const usageFile = join(options.home, "usage.json");
  mkdirSync(join(config, "agents"), { recursive: true });
  // The skills of a checkout are found without trust too.
  const settings = {
    customAgents: { defaultLocalOnly: true },
    disableAllHooks: true,
    ignoredSkillsLocations: [checkout],
    memory: false,
  };
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings));

  // A personal agent goes before one of the checkout with the same name. In the prompt instead,
  // Copilot would replace every "@path" in the instructions by that file.
  const rules = `Follow these instructions of the repo.\n\n${readFileSync(options.instructionsFile, "utf8")}`;
  if (rules.length > MAX_INSTRUCTIONS) {
    throw new Error(
      `AGENTS.md is too long for Copilot, which takes ${MAX_INSTRUCTIONS} characters. Make it shorter and run again.`,
    );
  }
  writeFileSync(
    join(config, "agents/forge.agent.md"),
    `---\ndescription: Implements one story\n---\n${rules}`,
  );

  const args = [
    ...["--agent=forge", "--no-custom-instructions", "--disable-builtin-mcps"],
    // No shell, web, sub-agents or skills, so the agent cannot run code or send the token away.
    "--available-tools=view,create,edit,apply_patch,glob,grep",
    // Nobody can answer, so everything that is not allowed here is denied.
    ...["--allow-tool=write", "--deny-tool=shell,url,memory", "--no-ask-user"],
    "--disallow-temp-dir",
    `--model=${limits.model}`,
    `--max-ai-credits=${limits.max_credits}`,
    ...["--silent", "--no-color", "--no-auto-update", `--usage-output-file=${usageFile}`],
  ];
  const env = {
    COPILOT_GITHUB_TOKEN: options.modelKey,
    COPILOT_HOME: config,
    COPILOT_TELEMETRY_DISABLED: "true",
  };
  const program = { name: "GitHub Copilot CLI", command: "copilot", args, env };
  const exit = await runProgram(program, options);
  return existsSync(usageFile) ? { ...exit, usage: readFileSync(usageFile, "utf8") } : exit;
}
