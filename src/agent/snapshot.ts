import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type Snapshot = {
  /** The text of a file in the base commit, or `undefined` when it has no such file. */
  readFile(path: string): string | undefined;
  /** The texts of all normal files in the base commit that `choose` wants. */
  readFiles(choose: (path: string, bytes: number) => boolean): { path: string; text: string }[];
  /**
   * Every difference between the base commit and the checkout, as a binary-safe patch. Without
   * `binary` it only says that such a file is different, which is enough to read.
   */
  diff(options?: { binary: boolean }): Buffer;
  /** Puts an earlier patch of `diff` in the checkout. */
  apply(patchFile: string): void;
};

/**
 * Copies the base commit from `source` to `gitDir`, a new folder outside the checkout. Later git calls use only
 * that copy, so config, hooks and filters that the agent leaves in the checkout never run.
 */
export function takeSnapshot(
  checkout: string,
  gitDir: string,
  baseSha: string,
  source = checkout,
): Snapshot {
  const git = (...args: string[]) => gitWith(undefined, ...args);
  const gitWith = (input: string | undefined, ...args: string[]) =>
    execFileSync("git", [`--git-dir=${gitDir}`, `--work-tree=${checkout}`, ...args], {
      cwd: checkout,
      env: {
        GIT_ATTR_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: gitDir,
        PATH: process.env.PATH,
      },
      maxBuffer: 200_000_000,
      ...(input !== undefined && { input }),
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });

  if (hasSavedToken(checkout)) {
    throw new Error(
      "The checkout holds a GitHub token. Use actions/checkout with `persist-credentials: false` and run again.",
    );
  }
  // The copy must use the same kind of ids as the checkout, or git cannot fetch from it.
  const format = baseSha.length === 64 ? "sha256" : "sha1";
  const init = ["init", "--quiet", "--bare", "--template=", `--object-format=${format}`, gitDir];
  execFileSync("git", init);
  git("fetch", "--quiet", "--no-tags", "--depth=1", source, baseSha);

  return {
    readFile(path) {
      const found = git("ls-tree", "--full-tree", baseSha, "--", path).toString();
      if (!found) return undefined;
      if (found.startsWith("120000")) {
        throw new Error(`${path} is a link. Replace it with a normal file and run again.`);
      }
      return git("cat-file", "blob", `${baseSha}:${path}`).toString();
    },
    readFiles(choose) {
      const tree = git("ls-tree", "-r", "-l", "-z", "--full-tree", baseSha).toString();
      const files = tree.split("\0").flatMap((line) => {
        // "mode blob id size<tab>path". A link or a submodule has another mode.
        const [, id, size, path] = /^100\d{3} blob (\w+) +(\d+)\t(.+)$/s.exec(line) ?? [];
        return id && path && choose(path, Number(size)) ? [{ id, path, size: Number(size) }] : [];
      });
      if (files.length === 0) return [];
      const ids = files.map(({ id }) => `${id}\n`).join("");
      const all = gitWith(ids, "cat-file", "--batch");
      let at = 0;
      return files.map(({ path, size }) => {
        const start = all.indexOf(10, at) + 1;
        at = start + size + 1;
        return { path, text: all.toString("utf8", start, start + size) };
      });
    },
    apply(patchFile) {
      git("apply", "--whitespace=nowarn", patchFile);
    },
    diff({ binary } = { binary: true }) {
      // Git reads the config of a nested repo, and leaves its files out of the patch.
      const nested = findNestedRepo(checkout);
      if (nested) {
        throw new Error(
          `The checkout has another git repo inside, at ${JSON.stringify(nested)}. Forge does not support that; remove it and run again.`,
        );
      }
      git("read-tree", baseSha);
      // Git skips files in the folder of a submodule, so that work would be lost.
      const submodule = findUsedSubmodule(checkout, git("ls-files", "--stage", "-z").toString());
      if (submodule) {
        throw new Error(
          `There are files in the folder of the submodule ${JSON.stringify(submodule)}. Forge cannot change a submodule; keep the story to this repo and run again.`,
        );
      }
      git("add", "--all");
      return git(
        ...["diff", "--cached", ...(binary ? ["--binary"] : []), "--full-index", "--no-renames"],
        ...["--no-ext-diff", "--no-textconv", baseSha],
      );
    },
  };
}

/** Finds the token that actions/checkout saves by default. Runs before the agent does. */
function hasSavedToken(checkout: string): boolean {
  const names = execFileSync("git", ["config", "--includes", "--name-only", "--list"], {
    cwd: checkout,
    encoding: "utf8",
  });
  return /\.extraheader$/im.test(names);
}

function findNestedRepo(checkout: string): string | undefined {
  const folders = [checkout];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.name.toLowerCase() === ".git") {
        if (folder !== checkout) return relative(checkout, folder);
      } else if (entry.isDirectory()) {
        folders.push(path);
      }
    }
  }
  return undefined;
}

/** `index` is the output of `git ls-files --stage -z`: "mode id stage<tab>path" for each file. */
function findUsedSubmodule(checkout: string, index: string): string | undefined {
  return index
    .split("\0")
    .filter((line) => line.startsWith("160000 "))
    .map((line) => line.slice(line.indexOf("\t") + 1))
    .find((path) => {
      const folder = join(checkout, path);
      return existsSync(folder) && statSync(folder).isDirectory() && readdirSync(folder).length > 0;
    });
}
