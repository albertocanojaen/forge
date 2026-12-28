import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { ExplainedError } from "../core/failure.js";
import type { Run } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { hasImage, imageFolder } from "./image.js";
import { callFilter } from "./syscalls.js";

/** What a worker may use at most. */
export type WorkerLimits = { memoryMb: number; cpus: number; processes: number; diskMb: number };
export const WORKER_LIMITS: WorkerLimits = {
  ...{ memoryMb: 4_096, cpus: 2, processes: 512, diskMb: 2_048 },
};

export type WorkerOptions = {
  /** Its own name in systemd, so that Forge stops exactly this one. */
  id: string;
  /** The folder of the image. */
  image: string;
  command: string[];
  /** All variables that it gets. */
  env?: Record<string, string>;
  /** Files and folders of this computer that it can read, at another place. */
  readable?: { from: string; to: string }[];
  /** Folders of this computer instead of the empty `/work` and home, for work in several workers. */
  writable?: { work: string; home: string } | undefined;
  /** A socket that it can use. Only for the way to the one service that a person allowed. */
  sockets?: { from: string; to: string }[];
  limits?: WorkerLimits;
};

/** The folders in the worker that it can write to. Everything in them is gone when it ends. */
export const WORK = "/work";
export const HOME = "/home/worker";
/** Where the worker leaves its result, and where the filter of its calls comes in. */
export const RESULT_FD = 3;
const FILTER_FD = 4;

export const unitOf = (id: string): string => {
  if (!/^[\w-]{1,100}$/.test(id)) throw new Error("This is not an id of a worker.");
  return `forge-worker-${id}.scope`;
};

/**
 * The command that starts a worker. systemd limits what it uses, and bubblewrap gives it its own
 * files, processes, users and network. It sees nothing of this computer that is not named here.
 */
export function workerCommand(options: WorkerOptions): string[] {
  const { id, image, command, env = {}, readable = [], sockets = [], writable } = options;
  const { memoryMb, cpus, processes, diskMb } = options.limits ?? WORKER_LIMITS;
  const size = String(diskMb * 1_048_576);
  const limits = {
    MemoryMax: `${memoryMb}M`,
    MemorySwapMax: "0",
    TasksMax: String(processes),
    CPUQuota: `${Math.round(cpus * 100)}%`,
    OOMPolicy: "kill",
  };
  return [
    ...["systemd-run", "--user", "--scope", "--quiet", "--collect", `--unit=${unitOf(id)}`],
    ...Object.entries(limits).map(([name, value]) => `--property=${name}=${value}`),
    "--",
    ...["bwrap", "--unshare-user", "--unshare-all", "--disable-userns"],
    ...["--uid", "1000", "--gid", "1000", "--hostname", "forge", "--cap-drop", "ALL"],
    ...["--die-with-parent", "--new-session", "--seccomp", String(FILTER_FD), "--clearenv"],
    ...["--tmpfs", "/", ...rootOf(image), "--proc", "/proc", "--dev", "/dev"],
    ...[...(writable ? [] : [WORK, HOME]), "/tmp"].flatMap((folder) => [
      ...["--size", size, "--tmpfs", folder],
    ]),
    ...(writable ? ["--bind", writable.work, WORK, "--bind", writable.home, HOME] : []),
    ...readable.flatMap(({ from, to }) => ["--ro-bind", from, to]),
    ...sockets.flatMap(({ from, to }) => ["--bind", from, to]),
    ...["--remount-ro", "/", "--chdir", WORK],
    ...Object.entries({
      ...{ HOME, LANG: "C.UTF-8", TMPDIR: "/tmp" },
      PATH: "/usr/local/bin:/usr/bin:/bin",
      ...env,
    }).flatMap(([name, value]) => ["--setenv", name, value]),
    "--",
    ...command,
  ];
}

/** Every folder of the image on its own, because the places of the worker must be next to them. */
const rootOf = (image: string): string[] =>
  readdirSync(image, { withFileTypes: true }).flatMap((entry) => {
    const [from, to] = [join(image, entry.name), `/${entry.name}`];
    if (entry.isSymbolicLink()) return ["--symlink", readlinkSync(from), to];
    const isOwn = ["dev", "home", "proc", "sys", "tmp", "work"].includes(entry.name);
    return isOwn || !entry.isDirectory() ? [] : ["--ro-bind", from, to];
  });

/** Starts a worker. Its input and output are pipes, and `stdio[RESULT_FD]` has its result. */
export function startWorker(options: WorkerOptions, environment: NodeJS.ProcessEnv): ChildProcess {
  const [program = "", ...args] = workerCommand(options);
  const child = spawn(program, args, {
    // Only what systemd-run needs to find systemd. bubblewrap gives none of it to the worker.
    env: hostEnvironment(environment),
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
    // Ctrl+C in a terminal goes to Forge alone, which ends the worker and writes that down.
    detached: true,
  });
  const filter = child.stdio[FILTER_FD] as Writable;
  // It can be gone before it reads this. Its exit code says why.
  filter.on("error", () => {});
  filter.end(callFilter());
  return child;
}

function hostEnvironment(environment: NodeJS.ProcessEnv) {
  const { PATH, DBUS_SESSION_BUS_ADDRESS } = environment;
  const { XDG_RUNTIME_DIR } = userEnvironment(environment);
  return { PATH, XDG_RUNTIME_DIR, ...(DBUS_SESSION_BUS_ADDRESS && { DBUS_SESSION_BUS_ADDRESS }) };
}

/** Kills everything in a worker, also what left its group. It is fine when it is gone already. */
export async function stopWorker(run: Run, id: string): Promise<void> {
  await run("systemctl", ["--user", "kill", "--signal=SIGKILL", unitOf(id)]);
}

/** The workers that are alive, by their id. */
export async function liveWorkers(run: Run): Promise<string[]> {
  const args = ["--user", "list-units", "--type=scope", "--state=active", "--plain", "--no-legend"];
  const { code, stdout } = await run("systemctl", [...args, unitOf("ID").replace("ID", "*")]);
  if (code !== 0) throw new ExplainedError("systemd did not say which workers are alive.");
  return [...stdout.matchAll(/^forge-worker-([\w-]+)\.scope/gm)].flatMap(([, id]) => id ?? []);
}

export type Missing = { capability: string; remedy: string };

/** What this computer has not, and a worker needs. Forge never runs one without all of it. */
export async function missingCapability(input: {
  run: Run;
  data: string;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  uid?: number;
  readFile?: (path: string) => string;
}): Promise<Missing | undefined> {
  const { run, data, platform = process.platform, arch = process.arch } = input;
  const { uid = process.getuid?.() ?? 0 } = input;
  const { readFile = (path: string) => readFileSync(path, "utf8") } = input;
  if (platform !== "linux" || (arch !== "x64" && arch !== "arm64")) {
    return missing("Linux on x64 or arm64", "On Windows, run Forge inside WSL2.");
  }
  if (uid === 0) {
    return missing("a normal user", "Forge runs as root here. Run it as another user.");
  }
  const works = async (program: string, ...args: string[]) => (await run(program, args)).code === 0;
  if (!(await works("bwrap", "--version"))) {
    return missing("bubblewrap", "Install it, for example with `sudo apt install bubblewrap`.");
  }
  const own = ["--unshare-user", "--unshare-all", "--disable-userns", "--ro-bind", "/", "/"];
  if (!(await works("bwrap", ...own, "--proc", "/proc", "true"))) {
    return missing(
      "namespaces for normal users",
      `This Linux (${release()}) does not let bubblewrap make them. Allow them, or use Ubuntu 24.04 in WSL2.`,
    );
  }
  if (!(await works("systemd-run", "--user", "--scope", "--quiet", "--collect", "true"))) {
    return missing(
      "systemd for this user",
      "In WSL2, write `systemd=true` under `[boot]` in /etc/wsl.conf, and run `wsl --shutdown` in Windows.",
    );
  }
  let controllers = "";
  try {
    controllers = readFile(
      `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/cgroup.controllers`,
    );
  } catch {
    // The same as a file without them.
  }
  const absent = ["cpu", "memory", "pids"].filter((one) => !controllers.split(/\s+/).includes(one));
  if (absent.length > 0) {
    return missing(
      `limits for ${absent.join(", ")}`,
      "systemd does not give them to your user. Use cgroup v2 and a newer systemd.",
    );
  }
  if (!hasImage(data, arch)) {
    return missing("the image of the worker", "Run `forge local setup`.");
  }
  return undefined;
}

const missing = (capability: string, remedy: string): Missing => ({ capability, remedy });
export const missingText = ({ capability, remedy }: Missing) =>
  `${capability} is missing. ${remedy}`;

/** The folder of the image, or an error that names what is missing. Before every worker. */
export async function requireWorker(run: Run, data: string): Promise<string> {
  const found = await missingCapability({ run, data });
  if (!found) return imageFolder(data);
  throw new ExplainedError(`Forge did not start a worker, because ${missingText(found)}`);
}
