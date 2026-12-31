import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { type Config, parseConfig } from "../core/config.js";
import { watchForCrash } from "../core/crash.js";
import { olderTests } from "../core/criteria.js";
import { cleanEnd, cleanMessage } from "../core/failure.js";
import { findManager } from "../core/init.js";
import { cleanCommand } from "../core/job-log.js";
import { isPackageFile, lockCommand, type NewPackage, newPackages } from "../core/new-packages.js";
import type { PackageFacts } from "../core/packages.js";
import { type Tools, toolsSchema } from "../core/run-record.js";
import {
  SCREENSHOT_LIMITS,
  SCREENSHOTS_FILE,
  SCREENSHOTS_FOLDER,
  type Screenshots,
  SKIP_REASONS,
} from "../core/screenshots.js";
import {
  type Check,
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  type TestProblem,
  type TestResults,
  withoutMessages,
} from "../core/test-report.js";
import { type JUnitFiles, readJUnitFiles, removeJUnitFiles } from "./junit-files.js";
import { collectScreenshots } from "./screenshots.js";

const envSchema = z.object({
  /** A checkout of the base commit. Only its `forge.yml` is used. */
  FORGE_BASE: z.string().min(1),
  /** A checkout of the commit that `publish` pushed. */
  FORGE_CHECKOUT: z.string().min(1),
  FORGE_COMMIT: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
});
const SECRETS = [...Object.values(AGENT_SECRETS), "GITHUB_TOKEN", "GH_TOKEN"];
/** How many paths one line of the log names. */
const MAX_LISTED = 20;
const MINUTE = 60_000;
/** How long the last output of a command can take after its end. */
const REST_MS = 1_000;
/** How much of the end of an output is kept. Much more than is shown, so no secret is cut in two. */
export const KEPT_BYTES = 40_000;

export type VerifyOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where the results go. Must be outside the checkout. */
  folder: string;
  log: (line: string) => void;
  /** For the lines that the runner must read as commands. */
  toRunner?: (line: string) => void;
  limits?: { installMs: number; testMs: number };
  /** Says what the commands run with. Leave it out when they run in another place. */
  tools?: typeof toolsHere;
  /** Another place for the commands than this computer itself. */
  execute?: Execute;
  /** The lines with an id from before the story. Without it, they come from the base checkout. */
  before?: () => string[];
};

export type Stage = "install" | "test" | "check";
export type Ended = {
  ok: boolean;
  reason: string;
  crashed: boolean;
  timedOut: boolean;
  /** The end of it. */
  output: string;
};
/** Runs one command of `forge.yml` in the checkout, and stops all that it leaves. */
export type Execute = (command: string, stage: Stage, timeoutMs: number) => Promise<Ended>;

/**
 * The `verify` job: runs the project's own commands on the code of the agent and writes
 * `test-results.json`, `screenshots.json` and the folder `screenshots`. Failing tests and missing
 * results are results too, so they give exit code 0.
 */
export async function verifyJob(options: VerifyOptions): Promise<number> {
  const { environment, folder, log, toRunner = log } = options;
  // Together less than the time limit of the job in forge.yml.
  const limits = options.limits ?? { installMs: 10 * MINUTE, testMs: 30 * MINUTE };
  const env = envSchema.safeParse(environment);
  if (!env.success) {
    const names = env.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const secret = SECRETS.find((name) => environment[name]);
  if (secret) {
    log(`Error: ${secret} is set, and the tests must not get it. Remove it from this job.`);
    return 1;
  }
  const { FORGE_BASE: base, FORGE_CHECKOUT: checkout, FORGE_COMMIT: commit } = env.data;

  let app: Config["app"];
  let isOlder: ReturnType<typeof olderTests>;
  let packages: NewPackage[];
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
    if (head.trim() !== commit) {
      throw new Error("The checkout is not the commit that Forge pushed. Start a new run.");
    }
    app = parseConfig(readConfig(base)).app;
    // Before any code of the agent runs, because that can change the files.
    isOlder = olderTests(
      (options.before ?? (() => linesWithIds(base)))(),
      linesWithIds(checkout, commit),
    );
    // In another place there is no whole checkout of the base, so everything would look new.
    packages = options.before ? [] : newPackages(packagesIn(base), packagesIn(checkout));
  } catch (error) {
    log(`Error: ${messageOf(error)}`);
    return 1;
  }

  const execute: Execute =
    options.execute ??
    ((command, _stage, timeoutMs) =>
      runCommand(command, checkout, commandEnvironment(environment), timeoutMs));
  const run = async (command: string, stage: Stage, timeoutMs: number) => {
    // GitHub Actions must not read the output of the command as commands for the runner.
    const pause = randomUUID();
    log(`Running: ${command}`);
    toRunner(`::stop-commands::${pause}`);
    const ended = await execute(command, stage, timeoutMs);
    toRunner(`\n::${pause}::`);
    log(`The command ${ended.ok ? "went well" : ended.reason}.`);
    return ended;
  };
  const collect = (testsOk: boolean, since: number, expected: string[]): TestResults => {
    let files: JUnitFiles;
    try {
      // A later job passes these messages on, and does not know the values of this one.
      const clean = (message: string) => cleanMessage(message, environment);
      files = readJUnitFiles({ checkout, junit: app.junit, since, expected, clean });
    } catch (error) {
      log(`The JUnit file cannot be used: ${inLog(messageOf(error))}`);
      return problem("bad_junit");
    }
    const { report, missing, listed, unclear } = files;
    if (!report) return problem("no_junit");
    // The tests that did not run could be the ones that fail, so the others prove nothing.
    if (listed.length > 0) {
      log(`These files of app.junit are missing: ${listInLog(listed)}`);
      return problem("no_junit");
    }
    if (!testsOk && missing.length + unclear.length > 0) {
      if (missing.length > 0) {
        log(`The tests failed, and these JUnit files are missing: ${listInLog(missing)}`);
      }
      if (unclear.length > 0) {
        log(
          `The tests failed, and Forge cannot tell if all files are there for: ${listInLog(unclear)}. List the path of each file in app.junit, without "*".`,
        );
      }
      return problem("tests_incomplete");
    }
    if (!testsOk && report.failed === 0) return problem("tests_incomplete");
    // They still have to go well, but they say nothing about this story.
    const tests = report.tests.map((test) => ({
      ...test,
      criteria: test.criteria.filter((id) => !isOlder(test.name, id)),
    }));
    return { report: { ...report, tests } };
  };

  /** Runs a command of `app.checks` in the time that is left. */
  const check = async (command: string, end: number): Promise<Check> => {
    for (let tries = 0; tries < 2 && end > Date.now(); tries++) {
      const { ok, crashed, timedOut, output } = await run(command, "check", end - Date.now());
      if (ok) return { command, status: "passed" };
      if (timedOut) break;
      if (crashed) continue;
      const message = cleanCommand(output, environment);
      return { command, status: "failed", ...(message && { message }) };
    }
    return { command, status: "unfinished" };
  };

  // Before any code of the agent runs.
  const tools = options.tools?.(base, commandEnvironment(environment));
  const checks: Check[] = [];
  let results: TestResults;
  /** When the tests started, or `undefined` when they did not. */
  let since: number | undefined;
  const test = async (timeoutMs: number): Promise<TestResults> => {
    // The branch can hold old or made-up files, which would count when the tests write none.
    const expected = removeJUnitFiles({ checkout, junit: app.junit });
    // The clock of the file system is a few milliseconds behind, so leave a gap around this moment.
    since = Date.now() + 10;
    await wait(30);
    const { ok, crashed, output } = await run(app.test, "test", timeoutMs);
    if (!ok && crashed) return problem("crashed");
    const found = collect(ok, since, expected);
    const message = !ok && "problem" in found && cleanEnd(output, environment);
    return message ? { ...found, message } : found;
  };
  const installed = await run(app.install, "install", limits.installMs);
  if (installed.ok) {
    const end = Date.now() + limits.testMs;
    results = await test(limits.testMs);
    const left = end - Date.now();
    // Else a story would fail, or the agent would work on it again, for a mistake of Node.
    if ("problem" in results && results.problem === "crashed" && left > 0) {
      log("Node itself crashed, which says nothing about the tests. They run once more.");
      results = await test(left);
    }
    for (const command of app.checks) checks.push(await check(command, end));
  } else {
    // An old lockfile says only that it is old. Why it could not be updated helps the agent more.
    const lock = packages.length > 0 ? lockCommand(app.install) : undefined;
    const locked = lock ? await run(lock, "install", limits.installMs) : installed;
    const message = cleanEnd((locked.ok ? installed : locked).output, environment);
    results = { ...problem("install_failed"), ...(message && { message }) };
  }
  const all = () =>
    JSON.stringify({
      ...{ ...results, ...(checks.length > 0 && { checks }) },
      ...(packages.length > 0 && { packages }),
      ...(tools && { tools }),
    });
  let text = all();
  if ("report" in results && Buffer.byteLength(text) > MAX_RESULTS_BYTES) {
    results = { report: withoutMessages(results.report) };
    text = all();
  }
  if (Buffer.byteLength(text) > MAX_RESULTS_BYTES) {
    results = problem("bad_junit");
    text = all();
  }
  // Before the screenshots, so that no trouble with those can lose the results.
  writeNew(join(folder, RESULTS_FILE), text);
  if ("problem" in results) {
    log(`There are no test results: ${results.problem}.`);
  } else {
    const { passed, failed, skipped } = results.report;
    log(`Tests: ${passed} passed, ${failed} failed, ${skipped} skipped.`);
  }

  for (const { command, status } of checks) log(`Check ${inLog(command)}: ${status}.`);

  let screenshots: Screenshots = { saved: [], skipped: [], complete: true };
  try {
    const target = join(folder, SCREENSHOTS_FOLDER);
    setAside(target);
    if (since !== undefined) {
      screenshots = collectScreenshots({ checkout, path: app.screenshots, target, since });
    }
  } catch (error) {
    log(`The screenshots cannot be collected: ${inLog(messageOf(error))}`);
    const file = app.screenshots.slice(0, SCREENSHOT_LIMITS.path);
    screenshots = { saved: [], skipped: [{ file, reason: "unreadable" }], complete: false };
  }
  try {
    writeNew(join(folder, SCREENSHOTS_FILE), JSON.stringify(screenshots));
  } catch (error) {
    log(`The list of screenshots cannot be written: ${inLog(messageOf(error))}`);
  }
  log(`Screenshots: ${screenshots.saved.length || "none"}.`);
  for (const { file, reason } of screenshots.skipped) {
    log(`Skipped ${inLog(file)}: ${SKIP_REASONS[reason]}`);
  }
  if (!screenshots.complete) log("Forge could not look at all files, so some may be missing here.");
  return 0;
}

/** The packages of a checkout, as git lists them. Without git there are none. */
export function packagesIn(folder: string): PackageFacts[] {
  const { status, stdout } = spawnSync("git", ["ls-files", "-z"], {
    ...{ cwd: folder, encoding: "utf8", maxBuffer: 200_000_000 },
  });
  if (status !== 0) return [];
  return stdout
    .split("\0")
    .filter((path) => isPackageFile(path) && path.endsWith(".json"))
    .flatMap((path) => {
      const file = join(folder, path);
      // A link could lead out of the checkout.
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
      const packageJson = readFileSync(file, "utf8");
      return [{ folder: path === "package.json" ? "" : dirname(path), packageJson }];
    });
}

/** All lines with an id such as "AC1", in the files of a folder or of one of its commits. */
export function linesWithIds(folder: string, commit?: string): string[] {
  const pattern = ["--text", "--no-color", "-h", "-E", "-e", "AC[1-9]"];
  const { status, stdout } = spawnSync(
    "git",
    ["grep", ...(commit ? [...pattern, commit] : ["--no-index", ...pattern]), "--"],
    { cwd: folder, encoding: "utf8", maxBuffer: 200_000_000 },
  );
  // 1 says that there is none.
  if (status !== 0 && status !== 1) {
    throw new Error(
      "Forge cannot compare the tests with those from before the story. Start a new run.",
    );
  }
  return stdout.split("\n").filter(Boolean);
}

/**
 * Moves away what the tests left at a path of Forge. They can make a folder that cannot be removed,
 * but it can still get another name.
 */
function setAside(path: string) {
  try {
    renameSync(path, `${path}.${randomUUID()}`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

function writeNew(file: string, text: string) {
  setAside(file);
  // "wx" never writes through a link.
  writeFileSync(file, text, { flag: "wx" });
}

/** Untrusted text on one line, without "##[", which the runner reads as a command anywhere. */
function inLog(text: string): string {
  return JSON.stringify(text).replaceAll("##[", "#\\u0023[");
}

function listInLog(paths: string[]): string {
  const more = paths.length > MAX_LISTED ? ` and ${paths.length - MAX_LISTED} more` : "";
  return paths.slice(0, MAX_LISTED).map(inLog).join(", ") + more;
}

const problem = (name: TestProblem): TestResults => ({ problem: name });

function readConfig(base: string): string | undefined {
  try {
    return readFileSync(join(base, "forge.yml"), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** What the commands run with. It asks in the base commit, which can name the version. */
export function toolsHere(base: string, env: NodeJS.ProcessEnv): Tools {
  let manager: string | null = null;
  try {
    const { packageManager } = z
      .object({ packageManager: z.string().optional() })
      .parse(JSON.parse(readFileSync(join(base, "package.json"), "utf8")));
    const { name } = findManager(packageManager, { rootFiles: readdirSync(base) });
    const version = execFileSync(name, ["--version"], {
      ...{ cwd: base, env, encoding: "utf8", timeout: 20_000 },
      stdio: ["ignore", "pipe", "ignore"],
    });
    manager = toolsSchema.shape.manager.parse(`${name}@${version.trim()}`);
  } catch {
    // It is unknown then, and the tests can go well without it.
  }
  return { node: process.versions.node, manager, fingerprint: null };
}

/** Without the files that steer the later steps of the job. */
export function commandEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const hidden = /^(ACTIONS_|FORGE_|GITHUB_(ENV|OUTPUT|PATH|STATE|STEP_SUMMARY)$)/;
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !hidden.test(name)));
}

/** Runs a command of the base commit's `forge.yml` in a shell, and stops all that it leaves. */
export function runCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<Ended> {
  return new Promise((resolve) => {
    // Its own process group, so that everything it starts can be stopped with it.
    const child = spawn("bash", ["-e", "-o", "pipefail", "-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const watch = watchForCrash();
    let output = Buffer.alloc(0);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (part: Buffer) => {
        process.stderr.write(part);
        output = Buffer.concat([output, part]).subarray(-KEPT_BYTES);
        watch.read(part.toString("latin1"));
      });
    }
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const closed = new Promise((done) => child.once("close", done));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const end = async (ok: boolean, reason: string) => {
      clearTimeout(timer);
      stop();
      // A process that left the group can keep the output open, so do not wait long for the rest.
      await Promise.race([closed, wait(REST_MS)]);
      // Nothing may come later, when the runner reads the output as commands again.
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ ok, reason, crashed: watch.crashed(), timedOut, output: output.toString() });
    };
    child.on("error", (error) => end(false, `could not start: ${error.message}`));
    child.on("exit", (code) =>
      end(
        code === 0 && !timedOut,
        timedOut ? "took too long and was stopped" : `ended with exit code ${code ?? "none"}`,
      ),
    );
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
