import { spawn } from "node:child_process";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";

export type AgentOptions = {
  /** The folder the agent works in. */
  checkout: string;
  /** An empty folder outside the checkout, so no login or settings of this machine are found. */
  home: string;
  /** A file with the instructions of the repo, from the base commit. */
  instructionsFile: string;
  prompt: string;
  limits: Config["agent"];
  modelKey: string;
  path: string;
  timeoutMs: number;
  /** How long the agent gets to stop by itself before it is killed. */
  graceMs?: number;
};

const MAX_OUTPUT = 10_000_000;

/** Runs Claude Code once. Rejects only when it cannot start or prints too much. */
export function runClaude(options: AgentOptions): Promise<AgentExit> {
  const { limits, graceMs = 10_000 } = options;
  const args = [
    // No hooks, skills, MCP servers or CLAUDE.md from the checkout.
    ...["--bare", "--strict-mcp-config"],
    // No settings files, and file tools that stay inside the checkout.
    "--restricted",
    // No shell and no web, so the agent cannot run code, read the model key or send it away.
    ...["--tools", "Read,Edit,Write,Glob,Grep"],
    ...["--permission-mode", "acceptEdits", "--permission-prompts", "none"],
    ...["--append-system-prompt-file", options.instructionsFile],
    ...["--model", limits.model],
    ...["--max-turns", String(limits.max_turns)],
    ...["--max-budget-usd", String(limits.max_usd)],
    ...["--output-format", "json", "--no-session-persistence"],
    "--print",
  ];

  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, {
      cwd: options.checkout,
      // A full list and not a copy of our own environment, so no other secret gets in.
      env: {
        ANTHROPIC_API_KEY: options.modelKey,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        HOME: options.home,
        LANG: "C.UTF-8",
        PATH: options.path,
        TMPDIR: options.home,
      },
      // Its own process group, so that everything it starts can be stopped with it.
      detached: true,
    });
    const signal = (name: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, name);
      } catch {
        // The group is already gone.
      }
    };

    let timedOut = false;
    let tooLong = false;
    const timers = [
      setTimeout(() => {
        timedOut = true;
        // Claude Code ends its turn on SIGINT, which gives it a chance to report the cost.
        signal("SIGINT");
        timers.push(setTimeout(() => signal("SIGKILL"), graceMs));
      }, options.timeoutMs),
    ];

    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const) {
      child[name].setEncoding("utf8").on("data", (chunk: string) => {
        if (output[name].length + chunk.length > MAX_OUTPUT) {
          tooLong = true;
          signal("SIGKILL");
        } else {
          output[name] += chunk;
        }
      });
    }

    child.on("error", (error) => {
      for (const timer of timers) clearTimeout(timer);
      reject(new Error(`Claude Code could not start: ${error.message}. Install it and run again.`));
    });
    child.on("exit", () => {
      signal("SIGKILL");
      // A process that left the group can hold the output open for ever.
      const drop = () => {
        child.stdout.destroy();
        child.stderr.destroy();
      };
      timers.push(setTimeout(drop, graceMs));
    });
    child.on("close", (exitCode) => {
      for (const timer of timers) clearTimeout(timer);
      if (tooLong) {
        reject(new Error("The agent printed more than 10 MB, so Forge stopped it. Run again."));
      } else {
        resolve({ exitCode, timedOut, ...output });
      }
    });

    // The agent may stop before it reads the prompt; its exit code says why.
    child.stdin.on("error", () => {});
    child.stdin.end(options.prompt);
  });
}
