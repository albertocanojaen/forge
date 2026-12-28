import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { claudeProgram } from "../agent/claude.js";
import type { AgentOptions } from "../agent/program.js";
import type { AgentExit } from "../core/agent-run.js";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { ExplainedError } from "../core/failure.js";
import type { Run } from "../daemon/run.js";
import { configFile } from "../server/repo-list.js";
import { claudeFile } from "./claude-program.js";
import { CLAUDE_ENDPOINT, type ProxyOptions, startProxy } from "./proxy.js";
import { runInWorker } from "./run-worker.js";
import { HOME, WORK, type WorkerLimits } from "./worker.js";

const KEY = AGENT_SECRETS["claude-code"];

/** A file for the key, for a service that has no shell. Forge reads it and never writes it. */
export const keyFile = (environment: NodeJS.ProcessEnv): string =>
  join(dirname(configFile(environment)), "anthropic-key");

/** The command that a person gave, or the service, which sees no variable of a terminal. */
export type Starter = "command" | "service";

/**
 * The key for local runs: of the variable, or of the file. Never a login of Claude Code on this
 * computer. The errors say where it should be and nothing of what is there.
 */
export function localKey(environment: NodeJS.ProcessEnv, by: Starter = "command"): string {
  const file = keyFile(environment);
  let key = by === "command" ? environment[KEY] : undefined;
  if (!key && existsSync(file)) {
    if ((statSync(file).mode & 0o077) !== 0) {
      throw new ExplainedError(
        `Others on this computer can read ${file}. Run \`chmod 600\` on it, and run again.`,
      );
    }
    key = readFileSync(file, "utf8").trim();
  }
  if (!key) {
    throw new ExplainedError(
      by === "command"
        ? `A local run needs a key of the Anthropic API. Set ${KEY}, or write the key to ${file} with \`chmod 600\`, and run again.`
        : `The service needs a key of the Anthropic API, and sees no variable of your terminal. Write the key to ${file} with \`chmod 600\`, and run again.`,
    );
  }
  // Other characters cannot be in a header, and an error about them would show the key.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new ExplainedError(`The key in ${KEY} or ${file} has a character that no key has.`);
  }
  return key;
}

export type LocalAgentOptions = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  /** Of the worker. */
  id: string;
  signal?: AbortSignal | undefined;
  limits?: WorkerLimits;
  /** Only for tests: another program and another service. */
  program?: string;
  proxy?: ProxyOptions;
};

/**
 * `startAgent` for a worker on this computer, with the same arguments as in CI. The agent gets a copy
 * of the files, the key of its model and one way out. After a good end its files replace the ones in
 * the checkout.
 */
export function workerAgent(local: LocalAgentOptions) {
  return async function startAgent(options: AgentOptions): Promise<AgentExit> {
    const { limits, checkout, instructionsFile, prompt, timeoutMs, graceMs } = options;
    if (limits.runtime !== "claude-code") {
      throw new ExplainedError(`The agent "${limits.runtime}" cannot run on this computer yet.`);
    }
    const file = local.program ?? claudeFile(local.data);
    if (!existsSync(file)) {
      throw new ExplainedError("Claude Code for the worker is missing. Run `forge local setup`.");
    }
    const [command, instructions] = ["/forge/bin/claude", "/forge/AGENTS.md"];
    const { args, env } = claudeProgram({
      ...{ ...options, limits, checkout: WORK, home: HOME, instructionsFile: instructions },
    });
    const proxy = await startProxy(local.proxy ?? { endpoints: [CLAUDE_ENDPOINT] });
    const into = mkdtempSync(join(dirname(checkout), "result-"));
    try {
      const { run, environment, data, id, signal } = local;
      const exit = await runInWorker({
        ...{ run, environment, data, id, signal, into, proxy, files: checkout },
        ...(local.limits && { limits: local.limits }),
        job: { command, args, env, input: prompt, timeoutMs, graceMs },
        readable: [
          { from: file, to: command },
          { from: instructionsFile, to: instructions },
        ],
      });
      // What a reviewer leaves is thrown away.
      if (exit.exitCode === 0 && !exit.timedOut && !options.readOnly) replaceFiles(checkout, into);
      return exit;
    } finally {
      proxy.close();
      rmSync(into, { recursive: true, force: true });
    }
  };
}

/** Git of the checkout stays, because only Forge writes there. */
function replaceFiles(checkout: string, from: string) {
  for (const name of readdirSync(checkout)) {
    if (name !== ".git") rmSync(join(checkout, name), { recursive: true, force: true });
  }
  for (const name of readdirSync(from)) renameSync(join(from, name), join(checkout, name));
}
