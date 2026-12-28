import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import type { IPty } from "@lydell/node-pty";
import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { programOf } from "./terminal.js";

/** The server of Notion, with the same name and address as in the harness. */
export const NOTION = { name: "notion", url: "https://mcp.notion.com/mcp" };

type Answer = { code: number | undefined; stdout: string; stderr: string };
/** `unknown` is also a server that somebody set up in another way, which Forge does not touch. */
export type ConnectionState = "connected" | "login" | "missing" | "unknown";

/** How each agent says if it has the server, and how a person logs in to it. */
const AGENTS = {
  codex: {
    name: "Codex",
    look: ["mcp", "list", "--json"],
    state: codexState,
    // It goes on with the login by itself.
    add: ["mcp", "add", NOTION.name, "--url", NOTION.url],
    addsWithLogin: true,
  },
  claude: {
    name: "Claude Code",
    look: ["mcp", "get", NOTION.name],
    state: claudeState,
    add: ["mcp", "add", "--scope", "user", "--transport", "http", NOTION.name, NOTION.url],
    addsWithLogin: false,
  },
} as const;
const LOGIN = ["mcp", "login", NOTION.name];

export type ConnectionAgent = keyof typeof AGENTS;
export const CONNECTION_AGENTS = Object.keys(AGENTS) as [ConnectionAgent, ...ConnectionAgent[]];

export type Connection = {
  agent: ConnectionAgent;
  name: string;
  state: ConnectionState;
  /** A login goes on. The agent opens this page in the browser too. */
  login?: { url?: string };
  /** Why the last login did not work. */
  problem?: string;
};

const listSchema = z.array(z.object({ name: z.string(), auth_status: z.string() }));

function codexState({ code, stdout }: Answer): ConnectionState {
  if (code !== 0) return "unknown";
  try {
    const found = listSchema.parse(JSON.parse(stdout)).find(({ name }) => name === NOTION.name);
    if (!found) return "missing";
    if (found.auth_status === "not_logged_in") return "login";
    return ["o_auth", "bearer_token"].includes(found.auth_status) ? "connected" : "unknown";
  } catch {
    return "unknown";
  }
}

function claudeState({ code, stdout, stderr }: Answer): ConnectionState {
  if (code !== 0) return /No MCP server/i.test(stdout + stderr) ? "missing" : "unknown";
  const status = /^\s*Status:(.*)$/m.exec(stdout)?.[1] ?? "";
  if (/Needs authentication/i.test(status)) return "login";
  return /\bConnected\b/.test(status) ? "connected" : "unknown";
}

/** The page for the login. The output is untrusted, so only an address of the server counts. */
function loginPage(output: string): string | undefined {
  // Only with what comes after it, because the output can stop in the middle of the address.
  const found = stripVTControlCharacters(output).match(/https:\/\/\S+(?=\s)/g) ?? [];
  return found.find(
    (text) => URL.canParse(text) && new URL(text).origin === new URL(NOTION.url).origin,
  );
}

type Login = { pty: IPty; output: string; running: boolean; problem?: string };

export type Connections = ReturnType<typeof createConnections>;
type Options = {
  environment: NodeJS.ProcessEnv;
  /** How long a person gets to approve it. */
  timeoutMs?: number;
};

/** Connects the agents of this computer to Notion. The login stays with each agent. */
export function createConnections({ environment, timeoutMs = 300_000 }: Options) {
  const logins = new Map<ConnectionAgent, Login>();
  // The settings of a repo must not count, so not the folder where Forge started.
  const cwd = environment.HOME || homedir();

  const ask = (program: string, args: readonly string[]) =>
    new Promise<Answer>((resolve) => {
      const options = { env: environment, cwd, timeout: 30_000, maxBuffer: 10_000_000 };
      const child = execFile(program, [...args], options, (error, stdout, stderr) => {
        const code = !error ? 0 : typeof error.code === "number" ? error.code : undefined;
        resolve({ code, stdout, stderr });
      });
      child.stdin?.end();
    });

  async function look(agent: ConnectionAgent, program: string): Promise<Connection> {
    const { name, look: args, state } = AGENTS[agent];
    const login = logins.get(agent);
    if (login?.running) {
      const url = loginPage(login.output);
      return { agent, name, state: "login", login: { ...(url && { url }) } };
    }
    const now = state(await ask(program, args));
    const problem = now === "connected" ? undefined : login?.problem;
    return { agent, name, state: now, ...(problem && { problem }) };
  }

  return {
    /** Those that are installed here. */
    list: async (): Promise<Connection[]> => {
      const looks = CONNECTION_AGENTS.map((agent) => {
        const program = programOf(agent, environment);
        return program ? look(agent, program) : undefined;
      });
      return (await Promise.all(looks)).filter((one) => one !== undefined);
    },

    /** Adds the server when it is missing, and starts the login of the agent. */
    async connect(agent: ConnectionAgent): Promise<void> {
      const { name, add, addsWithLogin } = AGENTS[agent];
      const program = programOf(agent, environment);
      if (!program) throw new ExplainedError(`${name} is not installed. Install it and try again.`);
      // Only here, so the jobs in CI never load it.
      const { spawn } = await import("@lydell/node-pty");
      const { state } = await look(agent, program);
      if (logins.get(agent)?.running || state === "connected") return;
      if (state === "unknown") {
        throw new ExplainedError(
          `${name} does not say if it can log in to Notion. Run \`${agent} mcp list\` in a terminal to see why.`,
        );
      }
      let args: readonly string[] = LOGIN;
      if (state === "missing") {
        if (addsWithLogin) args = add;
        else if ((await ask(program, add)).code !== 0) {
          throw new ExplainedError(
            `${name} could not add Notion. Run \`${agent} ${add.join(" ")}\` in a terminal to see why.`,
          );
        }
      }
      if (logins.get(agent)?.running) return;
      // Claude Code logs in only in a terminal. A wide one does not cut the address into lines.
      const pty = spawn(program, [...args], { cols: 5_000, rows: 50, cwd, env: environment });
      const login: Login = { pty, output: "", running: true };
      logins.set(agent, login);
      const again = "Press Connect to try again.";
      const timer = setTimeout(() => {
        login.problem = `Nobody approved the login in time. ${again}`;
        pty.kill();
      }, timeoutMs);
      pty.onData((data) => {
        login.output = (login.output + data).slice(-50_000);
      });
      pty.onExit(({ exitCode }) => {
        clearTimeout(timer);
        login.running = false;
        // It has the address of the login, and nobody needs that any more.
        login.output = "";
        if (exitCode !== 0) {
          login.problem ??= `The login did not work. ${again} Or run \`${agent} ${LOGIN.join(" ")}\` in a terminal to see why.`;
        }
      });
    },

    stopAll(): void {
      for (const { pty, running } of logins.values()) if (running) pty.kill();
    },
  };
}
