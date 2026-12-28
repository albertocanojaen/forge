import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { ExplainedError } from "../core/failure.js";
import { plain, type Run } from "./run.js";

export const UNIT = "forge.service";
const MARK = "# Made by `forge daemon install`. Another install writes over it.";

export type ServiceState = {
  installed: boolean;
  /** "failed" also while systemd waits to start it again. */
  state: "running" | "stopped" | "failed";
  /** Since when, as systemd writes it, or "" when it never ran. */
  since: string;
  /** Only while it runs. */
  pid?: number;
};

/** The environment for `systemctl --user`, which a shell of WSL does not always have. */
export function userEnvironment(environment: NodeJS.ProcessEnv, uid = process.getuid?.() ?? 0) {
  return { ...environment, XDG_RUNTIME_DIR: environment.XDG_RUNTIME_DIR || `/run/user/${uid}` };
}

export function unitFile(environment: NodeJS.ProcessEnv): string {
  const { XDG_CONFIG_HOME: folder = "" } = environment;
  const config = isAbsolute(folder) ? folder : join(environment.HOME || homedir(), ".config");
  return join(config, "systemd/user", UNIT);
}

/** Only names of folders. A token must not get into a file. */
const KEPT = ["PATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR"];

export function unitText(input: {
  node: string;
  cli: string;
  environment: NodeJS.ProcessEnv;
}): string {
  const { node, cli, environment } = input;
  const variables = KEPT.flatMap((name) => {
    const value = environment[name];
    return value ? [`Environment=${quoted(`${name}=${value}`)}`] : [];
  });
  // In a command systemd also replaces "$".
  const command = [node, cli, "daemon", "run"].map((part) => quoted(part).replaceAll("$", "$$$$"));
  return `${MARK}
[Unit]
Description=Forge

[Service]
ExecStart=${command.join(" ")}
${variables.join("\n")}
Restart=on-failure
RestartSec=30
NoNewPrivileges=yes
SyslogIdentifier=forge

[Install]
WantedBy=default.target
`;
}

function quoted(text: string): string {
  if (/\p{Cc}/u.test(text)) {
    throw new ExplainedError(
      "A folder of Forge or in PATH has a line break in its name. Rename it.",
    );
  }
  return `"${text.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
}

/** The service of this person in systemd. */
export function createService(run: Run, file: string) {
  async function systemctl(...args: string[]): Promise<string> {
    const { code, stdout, stderr } = await run("systemctl", ["--user", ...args]);
    if (code === 0) return stdout;
    throw new ExplainedError(
      `systemd did not do "systemctl --user ${args.join(" ")}": ${plain(stderr) || "no reason given"}. Solve this and try again.`,
    );
  }
  const read = () => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  };
  const isOurs = () => read()?.startsWith(MARK) ?? false;

  return {
    file,
    async install(text: string): Promise<void> {
      if (read() !== undefined && !isOurs()) {
        throw new ExplainedError(
          `${file} exists, and Forge did not make it. Move it away and run again.`,
        );
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      await systemctl("daemon-reload");
      await systemctl("enable", UNIT);
      // Also takes a new version when it was running.
      await systemctl("restart", UNIT);
    },
    async uninstall(): Promise<boolean> {
      if (!isOurs()) return false;
      await systemctl("disable", "--now", UNIT);
      rmSync(file);
      await systemctl("daemon-reload");
      return true;
    },
    async change(action: "start" | "stop" | "restart"): Promise<void> {
      if (!isOurs()) throw notInstalled();
      await systemctl(action, UNIT);
    },
    async state(): Promise<ServiceState> {
      if (!isOurs()) return { installed: false, state: "stopped", since: "" };
      const names = "ActiveState,StateChangeTimestamp,MainPID";
      const output = await systemctl("show", UNIT, `--property=${names}`);
      const value = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(output)?.[1] ?? "";
      const active = value("ActiveState");
      const pid = Number(value("MainPID"));
      return {
        installed: true,
        state: ["active", "reloading"].includes(active)
          ? "running"
          : ["failed", "activating"].includes(active)
            ? "failed"
            : "stopped",
        since: value("StateChangeTimestamp"),
        ...(pid > 0 && { pid }),
      };
    },
    /** The newest lines, oldest first. */
    async log(lines: number): Promise<string> {
      const args = ["--user-unit", UNIT, "--lines", String(lines), "--no-pager", "--quiet"];
      const { code, stdout, stderr } = await run("journalctl", [...args, "--output", "short-iso"]);
      if (code === 0) return plain(stdout);
      throw new ExplainedError(
        `The log cannot be read: ${plain(stderr) || "journalctl did not start"}. Solve this and try again.`,
      );
    },
  };
}
export type Service = ReturnType<typeof createService>;

export const notInstalled = () =>
  new ExplainedError("Forge is not installed as a service. Run `forge daemon install`.");
