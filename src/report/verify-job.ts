import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { type Config, parseConfig } from "../core/config.js";
import {
  SCREENSHOT_LIMITS,
  SCREENSHOTS_FILE,
  SCREENSHOTS_FOLDER,
  type Screenshots,
  SKIP_REASONS,
} from "../core/screenshots.js";
import {
  MAX_RESULTS_BYTES,
  RESULTS_FILE,
  type TestProblem,
  type TestResults,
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

export type VerifyOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where the results go. Must be outside the checkout. */
  folder: string;
  log: (line: string) => void;
  /** For the lines that the runner must read as commands. */
  toRunner?: (line: string) => void;
  limits?: { installMs: number; testMs: number };
};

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
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
    if (head.trim() !== commit) {
      throw new Error("The checkout is not the commit that Forge pushed. Start a new run.");
    }
    app = parseConfig(readConfig(base)).app;
  } catch (error) {
    log(`Error: ${messageOf(error)}`);
    return 1;
  }

  const run = async (command: string, timeoutMs: number) => {
    // GitHub Actions must not read the output of the command as commands for the runner.
    const pause = randomUUID();
    log(`Running: ${command}`);
    toRunner(`::stop-commands::${pause}`);
    const ended = await runCommand(command, checkout, commandEnvironment(environment), timeoutMs);
    toRunner(`\n::${pause}::`);
    log(`The command ${ended.ok ? "went well" : ended.reason}.`);
    return ended.ok;
  };
  const collect = (testsOk: boolean, since: number, expected: string[]): TestResults => {
    let files: JUnitFiles;
    try {
      files = readJUnitFiles({ checkout, junit: app.junit, since, expected });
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
    return !testsOk && report.failed === 0 ? problem("tests_incomplete") : { report };
  };

  let results: TestResults;
  /** When the tests started, or `undefined` when they did not. */
  let since: number | undefined;
  if (await run(app.install, limits.installMs)) {
    // The branch can hold old or made-up files, which would count when the tests write none.
    const expected = removeJUnitFiles({ checkout, junit: app.junit });
    // The clock of the file system is a few milliseconds behind, so leave a gap around this moment.
    since = Date.now() + 10;
    await wait(30);
    results = collect(await run(app.test, limits.testMs), since, expected);
  } else {
    results = problem("install_failed");
  }
  let text = JSON.stringify(results);
  if (Buffer.byteLength(text) > MAX_RESULTS_BYTES) {
    results = problem("bad_junit");
    text = JSON.stringify(results);
  }
  // Before the screenshots, so that no trouble with those can lose the results.
  writeNew(join(folder, RESULTS_FILE), text);
  if ("problem" in results) {
    log(`There are no test results: ${results.problem}.`);
  } else {
    const { passed, failed, skipped } = results.report;
    log(`Tests: ${passed} passed, ${failed} failed, ${skipped} skipped.`);
  }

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

/** Without the files that steer the later steps of the job. */
function commandEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const hidden = /^(ACTIONS_|FORGE_|GITHUB_(ENV|OUTPUT|PATH|STATE|STEP_SUMMARY)$)/;
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !hidden.test(name)));
}

/** Runs a command of the base commit's `forge.yml` in a shell, and stops all that it leaves. */
function runCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ ok: boolean; reason: string }> {
  return new Promise((resolve) => {
    // Its own process group, so that everything it starts can be stopped with it.
    const child = spawn("bash", ["-e", "-o", "pipefail", "-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", 2, 2],
    });
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const end = (ok: boolean, reason: string) => {
      clearTimeout(timer);
      stop();
      resolve({ ok, reason });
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
