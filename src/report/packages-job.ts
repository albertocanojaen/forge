import { execFileSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { takeSnapshot } from "../agent/snapshot.js";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { parseConfig } from "../core/config.js";
import { MANAGERS } from "../core/init.js";
import { isPackageFile, lockCommand, newPackages } from "../core/new-packages.js";
import { workItemSchema } from "../core/work-item.js";
import { commandEnvironment, packagesIn, runCommand } from "./verify-job.js";

const SECRETS = [...Object.values(AGENT_SECRETS), "GITHUB_TOKEN", "GH_TOKEN"];
const LOCKS = Object.values(MANAGERS).flatMap(({ locks }): string[] => [...locks]);
const LOCK_MS = 8 * 60_000;
const INSTALL_MS = 8 * 60_000;
const FORMAT_MS = 2 * 60_000;
/** What npm allows, and nothing that a program could read as an option. */
const NAME = /^(@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/;
const versionSchema = z.string().regex(/^\d+\.\d+\.\d+(-[\w.-]+)?$/);

export type PackagesOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where `work-item.json` is, and `changes.patch` of the agent in `work`. */
  folder: string;
  log: (line: string) => void;
  /** The newest version of a package. */
  newest?: (name: string, folder: string) => unknown;
};

/**
 * The `packages` job: puts the newest version in the place of "latest", updates the lockfile, formats
 * the files that the agent changed, and writes a new `changes.patch` with that. It can run code of the repo, so it has no secret. When it
 * cannot do its work, it leaves no patch: the one of the agent counts, and `verify` says what is wrong.
 */
export async function packagesJob(options: PackagesOptions): Promise<number> {
  const { environment, folder, log, newest = askNpm } = options;
  const target = join(folder, "changes.patch");
  rmSync(target, { force: true });
  const secret = SECRETS.find((name) => environment[name]);
  if (secret) {
    log(`Error: ${secret} is set, and the packages must not get it. Remove it from this job.`);
    return 1;
  }
  const temp = mkdtempSync(join(tmpdir(), "forge-packages-"));
  try {
    const checkout = realpathSync(z.string().min(1).parse(environment.FORGE_CHECKOUT));
    const { baseSha } = workItemSchema.parse(
      JSON.parse(readFileSync(join(folder, "work-item.json"), "utf8")),
    );
    const snapshot = takeSnapshot(checkout, join(temp, "base.git"), baseSha);
    const { app } = parseConfig(snapshot.readFile("forge.yml"));
    const before = packagesIn(checkout);
    snapshot.apply(join(folder, "work", "changes.patch"));
    // Git lists only files that it knows, and the patch can have new ones.
    execFileSync("git", ["add", "--all", "--intent-to-add"], { cwd: checkout });
    for (const { name, version, folder } of newPackages(before, packagesIn(checkout))) {
      if (version !== "latest" || !NAME.test(name)) continue;
      const found = versionSchema.safeParse(newest(name, checkout));
      if (found.success) setVersion(join(checkout, folder, "package.json"), name, found.data);
      else log(`There is no newest version of ${JSON.stringify(name)}.`);
    }

    const changed = changedFiles(checkout);

    // In a copy, so that nothing gets in the patch but the lockfile and the files of the agent.
    const copy = join(temp, "copy");
    cpSync(checkout, copy, { recursive: true, verbatimSymlinks: true });
    const run = (command: string, limit: number) =>
      runCommand(command, copy, commandEnvironment(environment), limit);
    if (changed.some(isPackageFile)) {
      const command = lockCommand(app.install);
      if (!command) {
        log("Forge does not know how to update the lockfile with app.install of forge.yml.");
        return 0;
      }
      const { ok, reason } = await run(command, LOCK_MS);
      if (!ok) {
        log(`The lockfile was not updated: the command ${reason}.`);
        return 0;
      }
      take(
        readdirSync(checkout).filter((name) => LOCKS.includes(name)),
        copy,
        checkout,
      );
      writeFileSync(target, snapshot.diff());
      log("The packages and the lockfile fit together.");
    }
    if (app.format) {
      const installed = await run(app.install, INSTALL_MS);
      if (!installed.ok) {
        log(`The files were not formatted: ${JSON.stringify(app.install)} ${installed.reason}.`);
        return 0;
      }
      // Many formatters end with an error when something is left that only a person can correct.
      const { ok, crashed, timedOut, reason } = await run(app.format, FORMAT_MS);
      if (crashed || timedOut) {
        log(`The files were not formatted: ${JSON.stringify(app.format)} ${reason}.`);
        return 0;
      }
      if (!ok) log(`${JSON.stringify(app.format)} ${reason}, so not everything is right yet.`);
      take(
        changed.filter((path) => !isPackageFile(path)),
        copy,
        checkout,
      );
      writeFileSync(target, snapshot.diff());
      log("The files of the agent have the format of the project.");
    }
    return 0;
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** What the patch added or changed, and not what it deleted. */
const changedFiles = (checkout: string): string[] =>
  execFileSync("git", ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", "HEAD"], {
    ...{ cwd: checkout, encoding: "utf8", maxBuffer: 200_000_000 },
  })
    .split("\0")
    .filter(Boolean);

/**
 * Brings these files back from the copy. Code of the repo ran there and can leave a link in the
 * place of a file or a folder, so only a real file inside of the copy counts.
 */
function take(paths: string[], copy: string, checkout: string) {
  const isReal = (root: string, path: string) => {
    try {
      const real = join(realpathSync(root), path);
      return realpathSync(real) === real && lstatSync(real).isFile();
    } catch {
      return false;
    }
  };
  for (const path of paths) {
    if (isReal(copy, path) && isReal(checkout, path)) {
      writeFileSync(join(checkout, path), readFileSync(join(copy, path)));
    }
  }
}

/**
 * Changes only this version, so that the rest of the file stays as the agent wrote it. The "^" is
 * there when the project has it in this file too.
 */
function setVersion(file: string, name: string, version: string) {
  const text = readFileSync(file, "utf8");
  const line = new RegExp(`("${name.replaceAll(".", "\\.")}"\\s*:\\s*)"latest"`, "g");
  const range = /"\s*:\s*"\^\d/.test(text) ? "^" : "";
  writeFileSync(file, text.replace(line, `$1"${range}${version}"`));
}

/** In the checkout, because a project can have its own registry. */
function askNpm(name: string, folder: string): unknown {
  try {
    return JSON.parse(
      execFileSync("npm", ["view", "--json", `${name}@latest`, "version"], {
        ...{ cwd: folder, encoding: "utf8", timeout: 60_000 },
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return undefined;
  }
}
