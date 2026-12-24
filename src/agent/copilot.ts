import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";
import { type AgentOptions, runProgram } from "./program.js";

type Limits = Extract<Config["agent"], { runtime: "copilot" }>;

/** What GitHub documents as the most that the instructions of a custom agent can be. */
const MAX_INSTRUCTIONS = 30_000;

const PROGRAM = { name: "GitHub Copilot CLI", command: "copilot" };
const skillsSchema = z.array(z.object({ name: z.string() }));

/**
 * Runs GitHub Copilot CLI once. Never pass `--trust-folder`, `--allow-all` or `--add-dir`: only a
 * folder without trust keeps the hooks, MCP servers, plugins and extensions of the checkout off.
 */
export async function runCopilot(options: AgentOptions<Limits>): Promise<AgentExit> {
  const { limits, checkout } = options;
  const config = join(options.home, "copilot");
  const usageFile = join(options.home, "usage.json");
  mkdirSync(join(config, "agents"), { recursive: true });
  const environment = { COPILOT_HOME: config, COPILOT_TELEMETRY_DISABLED: "true" };
  const settings = {
    customAgents: { defaultLocalOnly: true },
    disableAllHooks: true,
    // The skills of a checkout are found without trust too.
    ignoredSkillsLocations: [checkout],
    memory: false,
  };
  const save = (value: object) =>
    writeFileSync(join(config, "settings.json"), JSON.stringify(value));
  save(settings);
  // That leaves the files in .claude/commands, which can only be turned off by the name that Copilot
  // makes of them.
  save({ ...settings, disabledSkills: await listSkills(options, environment) });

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
    `---\ndescription: The agent of Forge\n---\n${rules}`,
  );

  const args = [
    ...["--agent=forge", "--no-custom-instructions", "--disable-builtin-mcps"],
    // No shell, web, sub-agents or skills, so the agent cannot run code or send the token away.
    `--available-tools=${options.readOnly ? "view,glob,grep" : "view,create,edit,apply_patch,glob,grep"}`,
    // Nobody can answer, so everything that is not allowed here is denied.
    ...(options.readOnly
      ? ["--deny-tool=write,shell,url,memory"]
      : ["--allow-tool=write", "--deny-tool=shell,url,memory"]),
    "--no-ask-user",
    "--disallow-temp-dir",
    `--model=${limits.model}`,
    `--max-ai-credits=${limits.max_credits}`,
    ...["--silent", "--no-color", "--no-auto-update", `--usage-output-file=${usageFile}`],
  ];
  const env = {
    ...environment,
    COPILOT_GITHUB_TOKEN: options.modelKey,
  };
  const program = { ...PROGRAM, args, env };
  const exit = await runProgram(program, options);
  return existsSync(usageFile) ? { ...exit, usage: readFileSync(usageFile, "utf8") } : exit;
}

/** The names of all skills that Copilot still finds. It does not need the token for this. */
async function listSkills(
  options: AgentOptions<Limits>,
  env: Record<string, string>,
): Promise<string[]> {
  const program = { ...PROGRAM, args: ["skill", "list", "--json"], env };
  const exit = await runProgram(program, { ...options, prompt: "", timeoutMs: 60_000 });
  try {
    if (exit.exitCode === 0) return skillsSchema.parse(JSON.parse(exit.stdout)).map((s) => s.name);
  } catch {
    // Not the list. The error below says so.
  }
  throw new Error(
    `GitHub Copilot CLI did not list its skills (exit code ${exit.exitCode ?? "none"}), so Forge cannot turn off those of the repo. Run again.`,
  );
}
