import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  INIT_PATHS,
  type InitPlan,
  lineDiff,
  planInit,
  RESTRICTIONS_WORKFLOW,
  VERIFY_WORKFLOW,
} from "./core/init.js";
import { findPackages } from "./core/packages.js";
import { readUntrustedFile } from "./report/untrusted-file.js";

const MAX_FILE_BYTES = 100_000;
const MAX_LOCK_BYTES = 100_000_000;
/** The root of the installed package. */
const PACKAGE = join(import.meta.dirname, "..");

export type InitOptions = {
  args: string[];
  folder: string;
  log: (line: string) => void;
  /** Leave it out when nobody can answer. Then no file is overwritten. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
  /** The commit that `pnpm pack` recorded in this package. */
  commit?: string;
};

/** `forge init`: shows the plan of `src/core/init.ts`, asks, and writes the files. */
export async function init(options: InitOptions): Promise<number> {
  const { folder, log, ask } = options;
  try {
    const { values } = parseArgs({
      args: options.args,
      options: { commit: { type: "string" }, verify: { type: "boolean" } },
    });
    const commit = values.commit ?? options.commit ?? packedCommit();
    const plan = await planFor(realpathSync(folder), commit, values.verify);
    // Looks at every path before the first change, so a problem leaves the repo as it was.
    const files = plan.files.map((file) => ({ ...file, old: readTarget(folder, file.path) }));
    for (const line of plan.found) log(line);

    for (const { path, content, old } of files) {
      // Git on Windows can change the line ends.
      if (old?.replaceAll("\r\n", "\n") === content.replaceAll("\r\n", "\n")) {
        log(`Already right: ${path}`);
        continue;
      }
      if (old !== undefined) {
        log(`\n${path} exists. The change would be:\n\n${lineDiff(old, content)}`);
        if (!(await ask?.(`Overwrite ${path}?`))) {
          log(`Not changed: ${path}${ask ? "" : ". To overwrite it, run this in a terminal."}`);
          continue;
        }
      }
      try {
        writeTarget(folder, path, content, old);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Could not write ${path}. ${reason} Solve this and run "forge init" again; it goes on where it stopped.`,
        );
      }
      log(`Written: ${path}`);
    }
    log(`\nStill to do:\n${plan.todo.map((step, i) => `${i + 1}. ${step}`).join("\n")}`);
    return 0;
  } catch (error) {
    // The message can have text of the repo, which must not send commands to the terminal.
    const reason = error instanceof Error ? error.message : String(error);
    log(`Error: ${reason.replace(/[^\P{Cc}\n\t]/gu, "\uFFFD")}`);
    return 1;
  }
}

/** Asks in the terminal. Everything but "y" or "yes" is a no, also the end of the input. */
export async function askInTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const closed = new Promise<string>((resolve) => terminal.once("close", () => resolve("")));
    const answer = await Promise.race([terminal.question(`${question} [y/N] `), closed]);
    return /^\s*y(es)?\s*$/i.test(answer);
  } finally {
    terminal.close();
  }
}

/** The commit that `pnpm pack` recorded in this package, or "" in a folder with the source. */
export function packedCommit(): string {
  const file = join(PACKAGE, "dist/commit");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

async function planFor(folder: string, commit: string, wanted = false): Promise<InitPlan> {
  const rootFiles = readdirSync(folder);
  if (!rootFiles.includes("package.json") || !rootFiles.includes(".git")) {
    throw new Error("Run this in the root folder of a Git repo that has a package.json.");
  }
  const packageJson = readUntrustedFile(folder, "package.json", 1_000_000) ?? "";
  const pnpmWorkspace = readUntrustedFile(folder, "pnpm-workspace.yaml", MAX_FILE_BYTES);
  // A folder or file that cannot be read is no package for Forge.
  const packages = await findPackages(
    { packageJson, pnpmWorkspace },
    {
      folders: async (place) => {
        try {
          const found = readdirSync(join(folder, place), { withFileTypes: true });
          return found.filter((one) => one.isDirectory()).map(({ name }) => name);
        } catch {
          return [];
        }
      },
      text: async (path) => {
        try {
          return readUntrustedFile(folder, path, 1_000_000);
        } catch {
          return undefined;
        }
      },
    },
  );
  const facts = {
    packageJson,
    rootFiles,
    yarnLock: readUntrustedFile(folder, "yarn.lock", MAX_LOCK_BYTES),
    packages,
    workflow: readTarget(folder, INIT_PATHS.workflow),
    config: readTarget(folder, INIT_PATHS.config),
    restrictions: readTarget(folder, RESTRICTIONS_WORKFLOW),
  };
  // A repo that has it gets the new version too.
  const verify = wanted || readTarget(folder, VERIFY_WORKFLOW) !== undefined;
  return planInit({ facts, commit, story: storyTemplate(), verify });
}

export const storyTemplate = () =>
  readFileSync(join(PACKAGE, ".github/ISSUE_TEMPLATE/story.md"), "utf8");

/** The file as it is now, or `undefined`. Throws when a link could lead out of the repo. */
export function readTarget(folder: string, path: string): string | undefined {
  for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) {
    const stat = lstatSync(join(folder, parent), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new Error(`${parent} is a link or not a folder. Replace it and run again.`);
    }
  }
  try {
    return readUntrustedFile(folder, path, MAX_FILE_BYTES);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Forge cannot use ${path}. ${reason} Move it away and run again.`);
  }
}

/** Writes a file that a person said yes to. Throws when it is not `old` any more. */
export function writeTarget(
  folder: string,
  path: string,
  content: string,
  old: string | undefined,
) {
  // The yes was for what the person saw.
  if (readTarget(folder, path) !== old) {
    throw new Error("It changed in the meantime.");
  }
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  const { O_NOFOLLOW, O_TRUNC, O_WRONLY } = constants;
  // Neither of the two writes through a link.
  const flags = old === undefined ? "wx" : O_WRONLY | O_TRUNC | O_NOFOLLOW;
  const handle = openSync(join(folder, path), flags);
  try {
    writeFileSync(handle, content);
  } finally {
    closeSync(handle);
  }
}
