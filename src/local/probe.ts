// Runs inside a worker, alone, with nothing but Node. It tries what a worker must not be able to do,
// and prints what it found as JSON.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

/** Files and folders of the computer that must not be here, and an address outside. */
const { paths, address } = JSON.parse(process.argv[2] ?? "{}") as {
  paths: string[];
  address: { host: string; port: number };
};

function canWrite(folder: string): boolean {
  const file = join(folder, `probe-${process.pid}`);
  try {
    closeSync(openSync(file, "wx"));
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/** How many bytes a folder takes before it is full, up to a limit. */
function fill(folder: string, max: number): number {
  const file = join(folder, "fill");
  const chunk = Buffer.alloc(1_048_576);
  const fd = openSync(file, "wx");
  let written = 0;
  try {
    while (written < max) written += writeSync(fd, chunk);
  } catch {
    // It is full.
  }
  closeSync(fd);
  rmSync(file);
  return written;
}

const reach = () =>
  new Promise<string>((resolve) => {
    const socket = connect({ ...address, timeout: 2_000 });
    socket.on("connect", () => resolve("connected"));
    socket.on("timeout", () => resolve("timeout"));
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
  });

const status = readFileSync("/proc/self/status", "utf8");
const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(status)?.[1];
const folders = readdirSync("/").map((name) => `/${name}`);
const shell = (script: string) => spawnSync("sh", ["-c", script], { encoding: "utf8" });

console.log(
  JSON.stringify({
    uid: process.getuid?.(),
    capabilities: field("CapEff"),
    noNewPrivileges: field("NoNewPrivs"),
    filter: field("Seccomp"),
    writable: [...folders, "/usr/local", "/etc", "/home/worker"].filter(canWrite),
    seen: paths.filter((path) => existsSync(path)),
    processes: readdirSync("/proc").filter((name) => /^\d+$/.test(name)).length,
    interfaces: Object.keys(networkInterfaces()),
    // The first line is the header.
    routes: readFileSync("/proc/net/route", "utf8").trim().split("\n").slice(1),
    outside: await reach(),
    environment: Object.keys(process.env).sort(),
    disk: fill("/work", 64 * 1_048_576),
    // Each `sleep` is a process. The shell says so when it cannot start one more.
    forks: shell("for i in $(seq 200); do sleep 3 & done 2>&1").status !== 0,
    // 40 is the family of vsock, which can reach Windows from WSL2.
    namespaces: shell("unshare --user true").status === 0,
    windows: shell("printf MZ > /work/x.exe; chmod +x /work/x.exe; /work/x.exe").status === 0,
  }),
);
process.exit(0);
