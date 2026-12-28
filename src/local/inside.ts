// Runs inside a worker as its first program, with nothing but Node. It gets one job on its input,
// starts the program of that job, and writes what is left in /work to the result.
import { spawn } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

/** The same as `InsideJob` in run-worker.ts, which writes it. */
type Job = {
  command: string;
  args: string[];
  /** Here and not in the command, because every program of the computer can read a command. */
  env: Record<string, string>;
  input: string;
  timeoutMs: number;
  graceMs: number;
  /** A folder whose files the program works on. */
  from?: string;
  /** If somebody wants the files that the program leaves. */
  sends: boolean;
  /** Where the proxy is, for a program that has one. */
  proxy?: { socket: string; port: number };
};

const RESULT = 3;
const WORK = "/work";
const job = JSON.parse(readFileSync(0, "utf8")) as Job;

function send(header: object, content?: Buffer) {
  const all = Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`),
    content ?? Buffer.alloc(0),
  ]);
  for (let at = 0; at < all.length; ) at += writeSync(RESULT, all, at);
}

/** Every file that a program left. Git of the first folder is not a part of the work. */
function sendFiles(folder = "") {
  for (const name of readdirSync(join(WORK, folder)).sort()) {
    const path = folder ? `${folder}/${name}` : name;
    if (path === ".git") continue;
    const file = join(WORK, path);
    const found = lstatSync(file);
    if (found.isDirectory()) sendFiles(path);
    else if (found.isSymbolicLink()) send({ type: "link", path, target: readlinkSync(file) });
    else if (found.isFile()) {
      const content = readFileSync(file);
      const runs = (found.mode & constants.S_IXUSR) !== 0;
      send({ type: "file", path, runs, size: content.length }, content);
    }
  }
}

if (job.from) {
  const git = join(job.from, ".git");
  cpSync(job.from, WORK, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => path !== git,
  });
}
const { proxy } = job;
if (proxy) {
  if (!existsSync(proxy.socket)) throw new Error("The way out of the worker is not here.");
  const server = createServer((client) => {
    const service = connect(proxy.socket);
    client.on("error", () => service.destroy());
    service.on("error", () => client.destroy());
    client.pipe(service).pipe(client);
  });
  await new Promise<void>((ready) => server.listen(proxy.port, "127.0.0.1", ready));
}

const child = spawn(job.command, job.args, {
  cwd: WORK,
  env: { ...process.env, ...job.env },
  stdio: ["pipe", "inherit", "inherit"],
  detached: true,
});
const signal = (name: NodeJS.Signals) => {
  try {
    if (child.pid) process.kill(-child.pid, name);
  } catch {
    // It is gone.
  }
};
let timedOut = false;
setTimeout(() => {
  timedOut = true;
  // An agent ends its turn then, and can still say what it cost.
  signal("SIGINT");
  setTimeout(() => signal("SIGKILL"), job.graceMs);
}, job.timeoutMs);
child.stdin.on("error", () => {});
child.stdin.end(job.input);
const exitCode = await new Promise<number | null>((resolve) => {
  child.on("error", (error) => {
    console.error(`The program could not start: ${error.message}`);
    resolve(127);
  });
  child.on("exit", (code) => resolve(code));
});
signal("SIGKILL");
// Nobody uses half of the work.
if (job.sends && exitCode === 0 && !timedOut) sendFiles();
// Last, so a result that was cut off has no end.
send({ type: "end", exitCode, timedOut });
process.exit(0);
