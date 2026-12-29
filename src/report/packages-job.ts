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
import { lockCommand, newPackages } from "../core/new-packages.js";
import { workItemSchema } from "../core/work-item.js";
import { commandEnvironment, packagesIn, runCommand } from "./verify-job.js";

const SECRETS = [...Object.values(AGENT_SECRETS), "GITHUB_TOKEN", "GH_TOKEN"];
const LOCKS = Object.values(MANAGERS).flatMap(({ locks }): string[] => [...locks]);
const LOCK_MS = 8 * 60_000;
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
 * The `packages` job: puts the newest version in the place of "latest", updates the lockfile, and
 * writes a new `changes.patch` with that. It can run code of the repo, so it has no secret. When it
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
    const command = lockCommand(parseConfig(snapshot.readFile("forge.yml")).app.install);
    if (!command) {
      log("Forge does not know how to update the lockfile with app.install of forge.yml.");
      return 0;
    }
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

    // In a copy, so that nothing but the lockfile gets in the patch.
    const copy = join(temp, "copy");
    cpSync(checkout, copy, { recursive: true, verbatimSymlinks: true });
    const { ok, reason } = await runCommand(
      command,
      copy,
      commandEnvironment(environment),
      LOCK_MS,
    );
    if (!ok) {
      log(`The lockfile was not updated: the command ${reason}.`);
      return 0;
    }
    const locks = readdirSync(checkout).filter((name) => LOCKS.includes(name));
    for (const name of locks) {
      const file = join(copy, name);
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) cpSync(file, join(checkout, name));
    }
    writeFileSync(target, snapshot.diff());
    log("The packages and the lockfile fit together.");
    return 0;
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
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
