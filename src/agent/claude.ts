import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";
import { type AgentOptions, runProgram } from "./program.js";

type Limits = Extract<Config["agent"], { runtime: "claude-code" }>;

/** Runs Claude Code once. Rejects only when it cannot start or prints too much. */
export function runClaude(options: AgentOptions<Limits>): Promise<AgentExit> {
  const { limits } = options;
  const args = [
    // No hooks, skills, MCP servers or CLAUDE.md from the checkout.
    ...["--bare", "--strict-mcp-config"],
    // No settings files, and file tools that stay inside the checkout.
    "--restricted",
    // No shell and no web, so the agent cannot run code, read the model key or send it away.
    ...["--tools", options.readOnly ? "Read,Glob,Grep" : "Read,Edit,Write,Glob,Grep"],
    ...["--permission-mode", "acceptEdits", "--permission-prompts", "none"],
    ...["--append-system-prompt-file", options.instructionsFile],
    ...["--model", limits.model],
    ...(limits.effort ? ["--effort", limits.effort] : []),
    ...["--max-turns", String(limits.max_turns)],
    ...["--max-budget-usd", String(limits.max_usd)],
    ...["--output-format", "json", "--no-session-persistence"],
    "--print",
  ];

  const env = {
    ANTHROPIC_API_KEY: options.modelKey,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  return runProgram({ name: "Claude Code", command: "claude", args, env }, options);
}
