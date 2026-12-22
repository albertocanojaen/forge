import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { type Config, parseConfig } from "../core/config.js";
import {
  SCREENSHOTS_FILE,
  SCREENSHOTS_FOLDER,
  type Screenshots,
  SKIP_REASONS,
} from "../core/screenshots.js";
import {
  MAX_RESULTS_BYTES,
  parseJUnit,
  RESULTS_FILE,
  type TestProblem,
  type TestReport,
  type TestResults,
} from "../core/test-report.js";
import { collectScreenshots } from "./screenshots.js";
import { readUntrustedFile } from "./untrusted-file.js";

const envSchema = z.object({
  /** A checkout of the base commit. Only its `forge.yml` is used. */
  FORGE_BASE: z.string().min(1),
  /** A checkout of the commit that `publish` pushed. */
  FORGE_CHECKOUT: z.string().min(1),
  FORGE_COMMIT: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
});
const SECRETS = ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "GH_TOKEN"];
const MAX_JUNIT_BYTES = 20_000_000;
const MINUTE = 60_000;

export type VerifyOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where the results go. Must be outside the checkout. */
  folder: string;
  log: (line: string) => void;
  limits?: { installMs: number; testMs: number };
};

/**
 * The `verify` job: runs the project's own commands on the code of the agent and writes
 * `test-results.json`, `screenshots.json` and the folder `screenshots`. Failing tests and missing
 * results are results too, so they give exit code 0.
 */
export async function verifyJob(options: VerifyOptions): Promise<number> {
  const { environment, folder, log } = options;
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
    log(`Running: ${command}\n::stop-commands::${pause}`);
    const ended = await runCommand(command, checkout, commandEnvironment(environment), timeoutMs);
    log(`\n::${pause}::\nThe command ${ended.ok ? "went well" : ended.reason}.`);
    return ended.ok;
  };
  const collect = (testsOk: boolean): TestResults => {
    let report: TestReport;
    try {
      const xml = readUntrustedFile(checkout, app.junit, MAX_JUNIT_BYTES);
      if (xml === undefined) return problem("no_junit");
      report = parseJUnit(xml);
    } catch (error) {
      log(`The JUnit file cannot be used: ${JSON.stringify(messageOf(error))}`);
      return problem("bad_junit");
    }
    return !testsOk && report.failed === 0 ? problem("tests_incomplete") : { report };
  };

  let results: TestResults;
  let screenshots: Screenshots = { saved: [], skipped: [], complete: true };
  if (await run(app.install, limits.installMs)) {
    // The branch can hold an old or made-up file, which would count when the tests write none.
    removeFile(join(checkout, app.junit));
    // The clock of the file system is a few milliseconds behind, so leave a gap around this moment.
    const since = Date.now() + 10;
    await wait(30);
    results = collect(await run(app.test, limits.testMs));
    const target = join(folder, SCREENSHOTS_FOLDER);
    screenshots = collectScreenshots({ checkout, path: app.screenshots, target, since });
  } else {
    results = problem("install_failed");
  }
  let text = JSON.stringify(results);
  if (Buffer.byteLength(text) > MAX_RESULTS_BYTES) {
    results = problem("bad_junit");
    text = JSON.stringify(results);
  }
  for (const [name, content] of [
    [RESULTS_FILE, text],
    [SCREENSHOTS_FILE, JSON.stringify(screenshots)],
  ] as const) {
    const file = join(folder, name);
    rmSync(file, { recursive: true, force: true });
    // "wx" never writes through a link.
    writeFileSync(file, content, { flag: "wx" });
  }
  if ("problem" in results) {
    log(`There are no test results: ${results.problem}.`);
  } else {
    const { passed, failed, skipped } = results.report;
    log(`Tests: ${passed} passed, ${failed} failed, ${skipped} skipped.`);
  }
  log(`Screenshots: ${screenshots.saved.length || "none"}.`);
  for (const { file, reason } of screenshots.skipped) {
    log(`Skipped ${JSON.stringify(file)}: ${SKIP_REASONS[reason]}`);
  }
  if (!screenshots.complete) log("There were too many files to look at all of them.");
  return 0;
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

function removeFile(file: string) {
  try {
    rmSync(file, { force: true });
  } catch {
    // It is a folder or behind a file, so it does not count as a JUnit file later either.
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
