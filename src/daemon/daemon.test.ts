import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OWN_VERSION } from "../update.js";
import { daemon } from "./daemon.js";
import type { Run, RunResult } from "./run.js";
import { writeRunning } from "./running.js";
import { unitText, userEnvironment } from "./service.js";

let home: string;
let unit: string;
/** Every program that was started, with the script of PowerShell in clear text. */
let calls: string[];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "forge-daemon-"));
  unit = join(home, ".config/systemd/user/forge.service");
  calls = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

type Fakes = {
  /** Answers for the calls that have this text. */
  answers?: Record<string, Partial<RunResult>>;
  yes?: boolean;
  distro?: string | undefined;
  systemd?: string;
  user?: string;
};
async function forge(command: string, fakes: Fakes = {}) {
  const { answers = {}, yes, systemd = home, user = "ana" } = fakes;
  const distro = "distro" in fakes ? fakes.distro : "Ubuntu-24.04";
  const run: Run = async (program, args) => {
    const last = args.at(-1) ?? "";
    const text = program.endsWith("powershell.exe")
      ? `powershell ${Buffer.from(last, "base64").toString("utf16le")}`
      : [program, ...args].join(" ");
    calls.push(text);
    const found = Object.entries(answers).find(([part]) => text.includes(part))?.[1];
    return { code: 0, stdout: "", stderr: "", ...found };
  };
  const lines: string[] = [];
  const questions: string[] = [];
  const code = await daemon({
    args: command.split(" "),
    environment: {
      HOME: home,
      XDG_DATA_HOME: join(home, "data"),
      PATH: "/bin",
      ...(distro ? { WSL_DISTRO_NAME: distro } : {}),
    },
    log: (line) => lines.push(line),
    ask:
      yes === undefined
        ? undefined
        : async (question) => {
            // Everything about the task is on the screen before the question.
            questions.push(`${lines.join("\n")}\n${question}`);
            return yes;
          },
    run,
    user,
    systemd,
    wait: async () => {},
  });
  return { code, text: lines.join("\n"), questions };
}
const windows = () => calls.filter((call) => call.startsWith("powershell"));

describe("install", () => {
  it("AC1 starts a service that also runs without a session", async () => {
    const { code } = await forge("install", { yes: false });
    expect(code).toBe(0);
    expect(calls).toEqual([
      "loginctl enable-linger ana",
      "systemctl --user show-environment",
      "systemctl --user daemon-reload",
      "systemctl --user enable forge.service",
      "systemctl --user restart forge.service",
    ]);
    expect(readFileSync(unit, "utf8")).toMatch(/^ExecStart=".*" ".*\/cli\.js" "daemon" "run"$/m);
    // A new version writes over its own file.
    expect((await forge("install", { yes: false })).code).toBe(0);
  });

  it("AC1 leaves a service with this name that Forge did not make", async () => {
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, "[Service]\n");
    const { code, text } = await forge("install", { yes: true });
    expect([code, text]).toEqual([1, expect.stringContaining("Move it away")]);
    await forge("uninstall");
    expect(readFileSync(unit, "utf8")).toBe("[Service]\n");
    expect(calls.join()).not.toMatch(/disable|restart/);
  });

  it("AC1 says what to do when systemd may not run services without a session", async () => {
    const { code, text } = await forge("install", { answers: { linger: { code: 1 } } });
    expect([code, text]).toEqual([1, expect.stringContaining("sudo loginctl enable-linger ana")]);
    expect(existsSync(unit)).toBe(false);
  });

  it("AC2 shows the Windows task and creates it only after a yes", async () => {
    const no = await forge("install", { yes: false });
    expect(no.questions[0]).toContain(
      "conhost.exe --headless wsl.exe --distribution Ubuntu-24.04 --user ana --exec sleep infinity 4680",
    );
    await forge("install");
    expect(windows()).toEqual([]);

    const yes = await forge("install", { yes: true });
    expect(yes.code).toBe(0);
    expect(windows()).toHaveLength(1);
    expect(windows()[0]).toContain("New-ScheduledTaskTrigger -AtLogOn -User $me");
    expect(windows()[0]).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
  });

  it("AC2 says why Windows did not create the task, and how to do it by hand", async () => {
    const stderr = '#< CLIXML\n<S S="Error">Access is denied._x000D__x000A_</S>';
    const { code, text } = await forge("install", {
      yes: true,
      answers: { "Register-ScheduledTask": { code: 1, stderr } },
    });
    expect(code).toBe(1);
    expect(text).toContain("did not create the task: Access is denied.\n");
    expect(text).toContain("as administrator:\n\n$ErrorActionPreference");
  });

  it.each([{ distro: "My 'Linux'; calc" }, { user: "a b" }])(
    "AC2 makes no task from a name that Windows could read as a command: %j",
    async (names) => {
      const { code } = await forge("install", { ...names, yes: true });
      expect([code, windows()]).toEqual([0, []]);
    },
  );

  it("AC3 says which lines to add without systemd, and changes nothing", async () => {
    const { code, text } = await forge("install", { yes: true, systemd: join(home, "none") });
    expect(code).toBe(1);
    expect(text).toContain("[boot]\nsystemd=true\n");
    expect(calls).toEqual([]);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });

  it("does nothing outside WSL", async () => {
    expect((await forge("install", { distro: undefined })).text).toContain("only in WSL2");
    expect(calls).toEqual([]);
  });
});

describe("an installed service", () => {
  beforeEach(async () => {
    await forge("install", { yes: false });
    calls = [];
  });

  it("AC1 starts, stops, and gives its state and log", async () => {
    await forge("start");
    await forge("stop");
    expect(calls).toEqual([
      "systemctl --user start forge.service",
      "systemctl --user stop forge.service",
    ]);
    const states = {
      active: "running",
      activating: "failed",
      failed: "failed",
      inactive: "stopped",
    };
    for (const [active, word] of Object.entries(states)) {
      const stdout = `ActiveState=${active}\nStateChangeTimestamp=Wed 09:00\n`;
      const answers = { show: { stdout }, "Get-ScheduledTask": { stdout: "yes\r\n" } };
      const { code, text } = await forge("status", { answers });
      expect(text).toContain(`Forge: ${word} since Wed 09:00\nWindows task: there`);
      expect(code).toBe(word === "running" ? 0 : 1);
    }
    const log = await forge("logs", { answers: { journalctl: { stdout: "a\u001b[2J\nb\n" } } });
    expect(log.text).toBe("a[2J\nb");
  });

  it("AC6 of #331 says which version the service runs, and when that is not the installed one", async () => {
    await forge("install");
    const answers = { show: { stdout: "ActiveState=active\nMainPID=7\n" } };
    const old = await forge("status", { answers });
    expect(old.text).toContain("Version: older than 0.1.0-beta.5, installed: ");
    expect(old.text).toContain("Run `forge daemon install`");
    writeRunning(join(home, "data/forge"), OWN_VERSION, 7);
    const { text } = await forge("status", { answers });
    expect(text).toContain(`Version: ${OWN_VERSION}, installed: ${OWN_VERSION}`);
    expect(text).not.toContain("Run `forge daemon install`");
  });

  it("AC1 removes the service and the Windows task", async () => {
    const answers = { "Unregister-ScheduledTask": { stdout: "removed\r\n" } };
    const { code, text } = await forge("uninstall", { answers });
    expect(code).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(calls.slice(0, 2)).toEqual([
      "systemctl --user disable --now forge.service",
      "systemctl --user daemon-reload",
    ]);
    expect(windows()[0]).toContain("TaskName -eq 'Forge (Ubuntu-24.04)'");
    expect(text).toContain("The Windows task is removed");
    // Windows does not end it, and then WSL would stay open.
    expect(calls.at(-1)).toBe("pkill --uid ana --full --exact sleep infinity 4680");
  });

  it("AC1 says why systemd refused", async () => {
    const answers = { start: { code: 1, stderr: "Failed to connect to bus" } };
    expect((await forge("start", { answers })).text).toContain("Failed to connect to bus");
  });
});

it.each(["start", "stop", "status", "logs"])(
  "AC1 %s says when it is not installed",
  async (command) => {
    const { code, text } = await forge(command);
    expect([code, text]).toEqual([1, expect.stringContaining("Run `forge daemon install`")]);
    expect(calls).toEqual([]);
  },
);

it.each(["", "restart", "install --yes"])('shows the commands for "%s"', async (command) => {
  expect(await forge(command)).toMatchObject({ code: 1, text: expect.stringContaining("Usage:") });
});

it("keeps strange folders in one piece, and no token, in the file for systemd", () => {
  const text = unitText({
    node: "/a b/node",
    cli: '/50%/$HOME/"x"\\cli.js',
    environment: { PATH: "/x y:/bin", GH_TOKEN: "secret", GH_CONFIG_DIR: "/gh" },
  });
  expect(text).toContain('ExecStart="/a b/node" "/50%%/$$HOME/\\"x\\"\\\\cli.js" "daemon" "run"\n');
  expect(text).toContain('Environment="PATH=/x y:/bin"\nEnvironment="GH_CONFIG_DIR=/gh"\n');
  expect(text).not.toContain("secret");
  expect(() => unitText({ node: "/a\nExecStart=/evil", cli: "", environment: {} })).toThrow("line");
});

it("finds the systemd of the person when the shell does not name it", () => {
  expect(userEnvironment({}, 1000).XDG_RUNTIME_DIR).toBe("/run/user/1000");
  expect(userEnvironment({ XDG_RUNTIME_DIR: "/x" }, 1000).XDG_RUNTIME_DIR).toBe("/x");
});
