import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRun, type Run } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import { imageFolder } from "./image.js";
import { callFilter } from "./syscalls.js";
import {
  liveWorkers,
  missingCapability,
  requireWorker,
  startWorker,
  stopWorker,
  type WorkerOptions,
  workerCommand,
} from "./worker.js";

const env = userEnvironment(process.env);
const run = createRun(env);
const data = dataFolder(process.env);
const problem = await missingCapability({ run, data });
// In CI one job prepares a computer that must be able to do it, so there a skip would hide a problem.
const canRun = !problem || process.env.FORGE_WORKER_TEST === "1";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-worker-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
const newId = () => `test-${process.pid}-${count++}`;

async function runWorker(options: Omit<WorkerOptions, "id" | "image">) {
  const child = startWorker(
    { id: newId(), image: await requireWorker(run, data), ...options },
    process.env,
  );
  child.stdin?.end();
  const output = { stdout: "", stderr: "" };
  child.stdout?.on("data", (chunk) => {
    output.stdout += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    output.stderr += chunk;
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, ...output };
}

describe.skipIf(!canRun)("a real worker", () => {
  it("AC1 AC2 of #221 sees and reaches nothing of this computer, and keeps its limits", async () => {
    const secret = join(root, "secret.txt");
    writeFileSync(secret, "x");
    const paths = [
      ...[homedir(), secret, "/mnt/c", "/mnt/wslg", "/init", "/run/WSL", "/run/user"],
      ...["/run/docker.sock", "/var/run/docker.sock", "/run/dbus", "/sys/fs/cgroup"],
      ...["/tmp/.X11-unix", "/dev/vsock", "/dev/kmsg", "/dev/sda", `/proc/${process.pid}/root`],
    ];
    const probe = join(import.meta.dirname, "probe.ts");
    const { stdout, stderr } = await runWorker({
      command: [
        ...["node", "/forge/probe.ts"],
        JSON.stringify({ paths, address: { host: "1.1.1.1", port: 443 } }),
      ],
      readable: [{ from: probe, to: "/forge/probe.ts" }],
      limits: { memoryMb: 512, cpus: 1, processes: 60, diskMb: 16 },
    });
    expect(stderr).not.toContain("Error");
    expect(JSON.parse(stdout)).toEqual({
      uid: 1000,
      capabilities: "0000000000000000",
      noNewPrivileges: "1",
      filter: "2",
      writable: expect.toSatisfy((found: string[]) =>
        found.every((path) => ["/work", "/tmp", "/dev", "/home/worker"].includes(path)),
      ),
      seen: [],
      processes: expect.toSatisfy((found: number) => found <= 4),
      interfaces: ["lo"],
      routes: [],
      outside: "ENETUNREACH",
      environment: ["HOME", "LANG", "PATH", "PWD", "TMPDIR"],
      disk: 16 * 1_048_576,
      forks: true,
      namespaces: false,
      windows: false,
    });
  }, 60_000);

  it("AC1 of #221 cannot open a way to Windows that is no network", async () => {
    // Node has no such sockets, so this uses the Perl of the image. 40 is vsock and 2 is IPv4.
    const open = (family: number) =>
      `print socket(my $s, ${family}, 1, 0) ? "opened\\n" : "$!\\n";`;
    const { stdout } = await runWorker({ command: ["perl", "-e", open(40) + open(2)] });
    expect(stdout).toBe("Address family not supported by protocol\nopened\n");
  }, 30_000);

  it("AC2 of #221 ends when it takes too much memory", async () => {
    const { code, stdout } = await runWorker({
      command: ["node", "-e", 'Buffer.alloc(400e6, 1); console.log("too much")'],
      limits: { memoryMb: 200, cpus: 1, processes: 60, diskMb: 16 },
    });
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
  }, 30_000);

  it("stops everything in a worker, and only in that one", async () => {
    const image = await requireWorker(run, data);
    const ids = [newId(), newId()];
    const [first = "", second = ""] = ids;
    const command = ["sh", "-c", "setsid sleep 60 & echo ready; sleep 60"];
    const children = ids.map((id) => startWorker({ id, image, command }, process.env));
    await Promise.all(children.map((child) => new Promise((go) => child.stdout?.once("data", go))));
    expect(await liveWorkers(run)).toEqual(expect.arrayContaining(ids));
    const ended = new Promise((resolve) => children[0]?.on("close", resolve));
    await stopWorker(run, first);
    await ended;
    const live = await liveWorkers(run);
    expect([live.includes(first), live.includes(second)]).toEqual([false, true]);
    await stopWorker(run, second);
    // Again, when it is gone.
    await stopWorker(run, first);
  }, 30_000);
});

describe("AC3 of #221 refuses, and names what is missing", () => {
  /** A computer that can do everything, but not the programs that `broken` matches. */
  const computer =
    (broken?: RegExp): Run =>
    async (program, args) => ({
      code: broken?.test([program, ...args].join(" ")) ? 1 : 0,
      ...{ stdout: "", stderr: "" },
    });
  const good = () => {
    mkdirSync(imageFolder(root, "x64"), { recursive: true });
    return {
      ...{ run: computer(), data: root, uid: 1000 },
      ...{ platform: "linux" as const, arch: "x64" as const },
      readFile: () => "cpuset cpu io memory pids\n",
    };
  };

  it("nothing on a good computer", async () => {
    expect(await missingCapability(good())).toBeUndefined();
  });

  it.each<[string, Partial<Parameters<typeof missingCapability>[0]>]>([
    ["Linux on x64 or arm64", { platform: "win32" }],
    ["Linux on x64 or arm64", { arch: "ia32" }],
    ["a normal user", { uid: 0 }],
    ["bubblewrap", { run: computer(/^bwrap --version/) }],
    ["namespaces for normal users", { run: computer(/^bwrap --unshare/) }],
    ["systemd for this user", { run: computer(/^systemd-run/) }],
    ["limits for memory, pids", { readFile: () => "cpu io\n" }],
    [
      "limits for cpu, memory, pids",
      {
        readFile: () => {
          throw new Error("ENOENT");
        },
      },
    ],
    ["the image of the worker", { data: "/nowhere" }],
  ])("%s", async (capability, change) => {
    const found = await missingCapability({ ...good(), ...change });
    expect(found).toEqual({ capability, remedy: expect.stringMatching(/\.$/) });
  });

  it("before it starts anything", async () => {
    const started: string[] = [];
    const watched: Run = (program, args) => {
      started.push(program);
      return computer(/^bwrap/)(program, args);
    };
    await expect(requireWorker(watched, root)).rejects.toThrow(
      /did not start a worker, because (bubblewrap|Linux|a normal user).* is missing\./,
    );
    expect(started).not.toContain("systemd-run");
  });
});

it("gives a worker no folder of this computer that nobody named", () => {
  for (const name of ["usr", "etc", "home", "dev", "work"]) mkdirSync(join(root, name));
  symlinkSync("usr/bin", join(root, "bin"));
  const command = workerCommand({ id: "a", image: root, command: ["true"] });
  const binds = command.flatMap((one, i) =>
    /bind/.test(one) ? [[one, command[i + 1], command[i + 2]]] : [],
  );
  expect(binds).toEqual([
    ["--ro-bind", join(root, "etc"), "/etc"],
    ["--ro-bind", join(root, "usr"), "/usr"],
  ]);
  expect(() => workerCommand({ id: "../x", image: root, command: [] })).toThrow();
});

it("has a filter for both kinds of processor, and for no other", () => {
  expect(callFilter("x64").length % 8).toBe(0);
  expect(callFilter("arm64").equals(callFilter("x64"))).toBe(false);
  expect(() => callFilter("ia32")).toThrow();
});

it("the probe runs without anything of Forge", () => {
  const probe = join(import.meta.dirname, "probe.ts");
  const args = [probe, JSON.stringify({ paths: ["/"], address: { host: "127.0.0.1", port: 1 } })];
  // Only that it starts: outside a worker it must not fill a disk.
  expect(spawnSync(process.execPath, ["--check", ...args]).status).toBe(0);
});
