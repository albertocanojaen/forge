import { execFileSync } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import { type Config, parseConfig } from "../core/config.js";
import { type Environment, fingerprintOf } from "../core/environment.js";
import { configHere, type Grant, type Policy, resolveMode } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import type { Run } from "../daemon/run.js";
import { createGit } from "../github/git.js";
import { claudeFile } from "./claude-program.js";
import { environmentOf } from "./environment.js";
import { localKey, type Starter } from "./local-agent.js";
import { missingCapability, missingText } from "./worker.js";

type PolicyCheck = Extract<Policy, { allowed: false }>["check"];
export type CheckId = "isolation" | "disk" | "agent" | "key" | "toolchain" | PolicyCheck;
/** `problem` says what is wrong and what to do. Without it, the check went well. */
export type Check = { id: CheckId; found: string; problem?: undefined } | Failed;
type Failed = { id: CheckId; problem: string };

/** A run copies the project, installs its packages and keeps what it leaves. */
const LEAST_FREE = 5_000_000_000;

/** The same words in `forge local check` and in a start that stops. */
export const checkText = ({ id, problem }: Failed) => `${id}: ${problem}`;
export const isFailed = (check: Check): check is Failed => check.problem !== undefined;
const blocked = (check: Failed) => new ExplainedError(checkText(check));

const attempt = (id: CheckId, action: () => string): Check => {
  try {
    return { id, found: action() };
  } catch (error) {
    return { id, problem: error instanceof Error ? error.message : String(error) };
  }
};

export type ComputerInput = {
  run: Run;
  data: string;
  environment: NodeJS.ProcessEnv;
  /** Who starts the run. */
  by?: Starter;
  /** Of the disk with the folder of Forge, in bytes. */
  freeBytes?: number;
};

/** What this computer needs for any local run. It asks no service and shows no key. */
export async function checkComputer(input: ComputerInput): Promise<Check[]> {
  const { run, data, environment, by, freeBytes = freeAt(data) } = input;
  const missing = await missingCapability({ run, data });
  const gb = (bytes: number) => `${(bytes / 1e9).toFixed(0)} GB`;
  return [
    missing
      ? { id: "isolation", problem: missingText(missing) }
      : { id: "isolation", found: "a worker can run here" },
    freeBytes < LEAST_FREE
      ? {
          id: "disk",
          problem: `${gb(freeBytes)} are free, and a run can need ${gb(LEAST_FREE)}. Free some space.`,
        }
      : { id: "disk", found: `${gb(freeBytes)} are free` },
    existsSync(claudeFile(data))
      ? { id: "agent", found: "Claude Code for the worker is here" }
      : { id: "agent", problem: "Claude Code for the worker is missing. Run `forge local setup`." },
    attempt("key", () => {
      localKey(environment, by);
      return "there is one, and nobody asked the service if it works";
    }),
  ];
}

function freeAt(folder: string): number {
  // The folder of Forge can be missing before the first run.
  while (!existsSync(folder)) folder = dirname(folder);
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
}

/** The Git folder of a clone, and the full id of a commit in it. */
function commitIn(clone: string, name: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: clone,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    return {
      git: git("rev-parse", "--absolute-git-dir").trim(),
      baseSha: git("rev-parse", "--verify", "--end-of-options", `${name}^{commit}`).trim(),
    };
  } catch {
    throw new ExplainedError(
      `The commit ${name} is not in ${clone}. Run this in a clone of the repo, after \`git fetch\`.`,
    );
  }
}

/** What the tests of a commit run with. It throws in the words of the check "toolchain". */
export function requireEnvironment(data: string, clone: string, commit: string): Environment {
  let environment: Environment | undefined;
  const check = attempt("toolchain", () => {
    environment = environmentOf({ data, ...commitIn(clone, commit) });
    return "";
  });
  if (!environment) throw blocked({ id: "toolchain", problem: check.problem ?? "" });
  return environment;
}

/** What a repo needs for a local run: the permission of this person, and tests that can run here. */
export function checkRepo(input: {
  data: string;
  clone: string;
  repo: string;
  grants: Grant[];
}): Check[] {
  const { data, clone, repo, grants } = input;
  const toolchain = attempt("toolchain", () => {
    const environment = environmentOf({ data, ...commitIn(clone, "HEAD") });
    const { node, manager } = environment;
    return `Node ${node}, ${manager.name} ${manager.version}, fingerprint ${fingerprintOf(environment)}`;
  });
  let config: Config;
  try {
    const { git, baseSha } = commitIn(clone, "HEAD");
    ({ config } = configHere(parseConfig(createGit(git, "", "").text(baseSha, "forge.yml"))));
  } catch {
    // The toolchain needs the same file, and says what is wrong with it.
    return [toolchain];
  }
  const policy = resolveMode({
    ...{ repo, wanted: "local", agent: config.agent, review: config.review !== false, grants },
  });
  return [
    toolchain,
    policy.allowed
      ? { id: "grant", found: `you allowed local runs of ${repo}` }
      : { id: policy.check, problem: policy.reason },
  ];
}

/** Stops a start at the first thing that is missing. */
export function requireAll(checks: Check[]): void {
  const failed = checks.find(isFailed);
  if (failed) throw blocked(failed);
}
