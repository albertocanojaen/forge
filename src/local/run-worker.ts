import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import type { AgentExit } from "../core/agent-run.js";
import { ExplainedError } from "../core/failure.js";
import { plain, type Run } from "../daemon/run.js";
import type { ModelProxy } from "./proxy.js";
import {
  RESULT_FD,
  requireWorker,
  startWorker,
  stopWorker,
  type WorkerLimits,
  type WorkerOptions,
} from "./worker.js";

/** One job for a worker. The key is only in `env`, which no command of this computer shows. */
export type InsideJob = {
  command: string;
  args: string[];
  env: Record<string, string>;
  input: string;
  timeoutMs: number;
  graceMs: number;
  from?: string;
  /** If somebody wants the files that the program leaves. */
  sends: boolean;
  proxy?: { socket: string; port: number };
};

const INPUT = "/forge/input";
const PROXY_SOCKET = "/forge/model.sock";
const PROXY_PORT = 3128;
export const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;
const MAX_OUTPUT = 10_000_000;
export const MAX_RESULT = 300_000_000;
const MAX_FILES = 50_000;
/** Paths and links are short. A longer line is not one of ours. */
const MAX_HEADER = 20_000;

/** A program of Forge that runs in a worker. In a test it is still TypeScript. */
export const insideFile = (name: string): string =>
  join(import.meta.dirname, `${name}${extname(import.meta.filename)}`);

export type WorkerRun = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  id: string;
  job: Omit<InsideJob, "from" | "sends" | "proxy" | "graceMs"> & { graceMs?: number | undefined };
  /** A folder of this computer whose files the program gets as its own copy. */
  files?: string | undefined;
  /** An empty folder for what the program leaves. Without it, nobody wants its files. */
  into?: string | undefined;
  proxy?: ModelProxy | undefined;
  readable?: WorkerOptions["readable"];
  writable?: WorkerOptions["writable"];
  /** Gets the output as it comes. Without it, the end of the run gives all of it. */
  onOutput?: (chunk: string) => void;
  limits?: WorkerLimits;
  signal?: AbortSignal | undefined;
};

/** Runs one program in a new worker, and removes the worker after that, however it ends. */
export async function runInWorker(options: WorkerRun): Promise<AgentExit> {
  const { run, environment, data, id, job, files, into, proxy, readable = [], signal } = options;
  signal?.throwIfAborted();
  const image = await requireWorker(run, data);
  const main = insideFile("inside");
  const inside = `/forge/inside${extname(main)}`;
  const child = startWorker(
    {
      ...{
        id,
        image,
        command: ["node", inside],
        ...(options.limits && { limits: options.limits }),
      },
      readable: [
        { from: main, to: inside },
        ...(files ? [{ from: files, to: INPUT }] : []),
        ...readable,
      ],
      writable: options.writable,
      sockets: proxy ? [{ from: proxy.socket, to: PROXY_SOCKET }] : [],
    },
    environment,
  );
  const { graceMs = 10_000 } = job;
  let problem: string | undefined;
  const stop = (why: string) => {
    problem ??= why;
    child.kill("SIGKILL");
    void stopWorker(run, id);
  };
  // The worker keeps the time itself. This is for one that does not.
  const timer = setTimeout(() => stop("did not stop in time"), job.timeoutMs + graceMs + 30_000);
  const abort = () => stop("was stopped");
  signal?.addEventListener("abort", abort, { once: true });
  const output = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const) {
    child[name]?.setEncoding("utf8").on("data", (chunk: string) => {
      if (options.onOutput) options.onOutput(chunk);
      else if (output[name].length + chunk.length > MAX_OUTPUT) stop("printed too much");
      else output[name] += chunk;
    });
  }
  const full: InsideJob = {
    ...{ ...job, graceMs },
    env: {
      ...job.env,
      ...(proxy && { HTTPS_PROXY: PROXY_URL }),
    },
    ...(files && { from: INPUT }),
    sends: into !== undefined,
    ...(proxy && { proxy: { socket: PROXY_SOCKET, port: PROXY_PORT } }),
  };
  child.stdin?.on("error", () => {});
  child.stdin?.end(JSON.stringify(full));
  const closed = new Promise<void>((resolve) => {
    child.on("close", () => resolve());
    child.on("error", () => resolve());
  });
  try {
    const result = await readResult(child.stdio[RESULT_FD] as Readable).catch((error: unknown) => {
      stop("gave a result that Forge does not take");
      return error instanceof ResultError ? error : new ResultError("it is damaged");
    });
    await closed;
    if (problem || result instanceof ResultError) {
      const why = result instanceof ResultError && !signal?.aborted ? `: ${result.message}` : "";
      // Of systemd or bubblewrap, when the worker did not even start.
      const said = child.exitCode ? plain(output.stderr).slice(-300) : "";
      throw new ExplainedError(
        `The worker ${problem ?? "ended"}${why}.${said && ` It said: ${said}`} Nothing of it is used. Run again.`,
      );
    }
    const { exitCode, timedOut } = result.end;
    if (into && exitCode === 0 && !timedOut) writeResult(into, result.files);
    return { exitCode, timedOut, ...output };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    // Also what its programs started. Without this a program could go on after its run.
    await stopWorker(run, id);
  }
}

export class ResultError extends Error {}

const pathSchema = z
  .string()
  .max(4_096)
  .refine(
    (path) =>
      path.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
      !path.includes("\0") &&
      !/^\.git(\/|$)/i.test(path),
  );
const headerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("file"),
    path: pathSchema,
    runs: z.boolean(),
    size: z.int().nonnegative().max(MAX_RESULT),
  }),
  z.strictObject({
    type: z.literal("link"),
    path: pathSchema,
    target: z
      .string()
      .min(1)
      .max(4_096)
      .refine((target) => !target.includes("\0")),
  }),
  z.strictObject({
    type: z.literal("end"),
    exitCode: z.int().nullable(),
    timedOut: z.boolean(),
  }),
]);
type Header = z.infer<typeof headerSchema>;
export type ResultFile =
  | { type: "file"; path: string; runs: boolean; content: Buffer }
  | { type: "link"; path: string; target: string };
export type WorkerResult = {
  files: ResultFile[];
  end: { exitCode: number | null; timedOut: boolean };
};

/** Reads what a worker sends. Nothing in it is trusted, and one wrong part makes all of it wrong. */
export async function readResult(
  stream: AsyncIterable<Buffer>,
  { maxBytes = MAX_RESULT, maxFiles = MAX_FILES } = {},
): Promise<WorkerResult> {
  const files: ResultFile[] = [];
  let end: WorkerResult["end"] | undefined;
  let waiting: Buffer[] = [];
  let length = 0;
  let total = 0;
  let file: Extract<Header, { type: "file" }> | undefined;
  const take = () => {
    const all = Buffer.concat(waiting);
    waiting = [];
    length = 0;
    return all;
  };
  const put = (rest: Buffer) => {
    if (rest.length > 0) waiting.push(rest);
    length = rest.length;
  };
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) throw new ResultError("it is too large");
    waiting.push(chunk);
    length += chunk.length;
    while (length > 0) {
      if (file) {
        if (length < file.size) break;
        const all = take();
        const { path, runs, size } = file;
        files.push({ type: "file", path, runs, content: all.subarray(0, size) });
        file = undefined;
        put(all.subarray(size));
        continue;
      }
      const all = take();
      const line = all.indexOf(0x0a);
      if (line < 0) {
        if (all.length > MAX_HEADER) throw new ResultError("it is damaged");
        put(all);
        break;
      }
      if (end) throw new ResultError("it goes on after its end");
      const header = headerOf(all.subarray(0, line));
      if (header.type === "end") {
        end = { exitCode: header.exitCode, timedOut: header.timedOut };
      } else if (files.length >= maxFiles) {
        throw new ResultError("it has too many files");
      } else if (header.type === "link") {
        files.push(header);
      } else if (header.size === 0) {
        files.push({
          type: "file",
          path: header.path,
          runs: header.runs,
          content: Buffer.alloc(0),
        });
      } else {
        file = header;
      }
      put(all.subarray(line + 1));
    }
  }
  if (!end || file || length > 0) throw new ResultError("it is not complete");
  return { files, end };
}

function headerOf(line: Buffer): Header {
  if (line.length > MAX_HEADER) throw new ResultError("it is damaged");
  try {
    return headerSchema.parse(JSON.parse(line.toString("utf8")));
  } catch {
    throw new ResultError("it has a file with a wrong name, or something else that is no file");
  }
}

/**
 * Writes the files to an empty folder. All folders come first and all links last, so nothing is ever
 * written through a link, and two things with the same name stop it.
 */
export function writeResult(folder: string, files: ResultFile[]): void {
  try {
    for (const { path } of files) mkdirSync(dirname(join(folder, path)), { recursive: true });
    for (const one of files) {
      if (one.type !== "file") continue;
      const file = join(folder, one.path);
      writeFileSync(file, one.content, { flag: "wx" });
      if (one.runs) chmodSync(file, 0o755);
    }
    for (const one of files) {
      if (one.type === "link") symlinkSync(one.target, join(folder, one.path));
    }
  } catch (error) {
    const code = error instanceof Error && "code" in error ? ` (${error.code})` : "";
    throw new ExplainedError(
      `Forge could not write the files of the worker${code}. Two of them can have the same name, or the disk is full. Run again.`,
    );
  }
}
