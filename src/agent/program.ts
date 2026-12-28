import { spawn } from "node:child_process";
import type { AgentExit } from "../core/agent-run.js";
import type { Config } from "../core/config.js";

export type AgentOptions<Limits = Config["agent"]> = {
  /** The folder the agent works in. */
  checkout: string;
  /** An empty folder outside the checkout, so no login or settings of this machine are found. */
  home: string;
  /** A file with the instructions of the repo, from the base commit. */
  instructionsFile: string;
  prompt: string;
  limits: Limits;
  modelKey: string;
  path: string;
  timeoutMs: number;
  /** For a review: the agent gets no tool that changes a file. */
  readOnly?: boolean;
  /** How long the agent gets to stop by itself before it is killed. */
  graceMs?: number;
};

export type Program = {
  /** What people call it, for error messages. */
  name: string;
  command: string;
  args: string[];
  /** All that it needs besides the folders and the path. Nothing else of our own gets in. */
  env: Record<string, string>;
  /** The most characters that it may print. */
  maxOutput?: number;
};

/** Runs an agent once. Rejects only when it cannot start or prints too much. */
export function runProgram(program: Program, options: AgentOptions<unknown>): Promise<AgentExit> {
  const { graceMs = 10_000 } = options;
  const { maxOutput = 10_000_000 } = program;
  return new Promise((resolve, reject) => {
    const child = spawn(program.command, program.args, {
      cwd: options.checkout,
      // A full list and not a copy of our own environment, so no other secret gets in.
      env: {
        ...program.env,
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
        // An agent ends its turn on SIGINT, which gives it a chance to report the cost.
        signal("SIGINT");
        timers.push(setTimeout(() => signal("SIGKILL"), graceMs));
      }, options.timeoutMs),
    ];

    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const) {
      child[name].setEncoding("utf8").on("data", (chunk: string) => {
        if (output[name].length + chunk.length > maxOutput) {
          tooLong = true;
          signal("SIGKILL");
        } else {
          output[name] += chunk;
        }
      });
    }

    child.on("error", (error) => {
      for (const timer of timers) clearTimeout(timer);
      reject(
        new Error(`${program.name} could not start: ${error.message}. Install it and run again.`),
      );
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
        const size = `${maxOutput / 1_000_000} MB`;
        reject(new Error(`The agent printed more than ${size}, so Forge stopped it. Run again.`));
      } else {
        resolve({ exitCode, timedOut, ...output });
      }
    });

    // The agent may stop before it reads the prompt; its exit code says why.
    child.stdin.on("error", () => {});
    child.stdin.end(options.prompt);
  });
}
