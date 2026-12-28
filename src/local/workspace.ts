import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Execution } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";

/** Which attempt it is for. Another attempt has another folder. */
export type AttemptId = Pick<Execution, "run" | "attempt">;
export type Workspace = {
  root: string;
  /** The files of the base commit, with a Git folder of its own that has only that commit. */
  checkout: string;
  /** For the task and the results, away from the files that an agent can change. */
  results: string;
};

export const attemptsFolder = (data: string) => join(data, "attempts");

export function workspaceOf(data: string, { run, attempt }: AttemptId): Workspace {
  if (![run, attempt].every((one) => Number.isSafeInteger(one) && one > 0)) {
    throw new Error("This is not an attempt.");
  }
  const root = join(attemptsFolder(data), `${run}-${attempt}`);
  return { root, checkout: join(root, "checkout"), results: join(root, "results") };
}

/**
 * Copies one commit of `source`, a repo on this computer, to the empty folder `checkout`. It takes
 * only what is in that commit: no changes that are not committed, no ignored files, no settings,
 * hooks or logins. Gives Git for that folder, which runs nothing that the repo names.
 */
export function checkOut(input: { source: string; baseSha: string; checkout: string }) {
  const { source, baseSha, checkout } = input;
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(baseSha)) throw new Error("This is not a commit.");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: checkout,
      env: {
        ...{ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1" },
        ...{ GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file", GIT_LFS_SKIP_SMUDGE: "1" },
        ...{ GIT_AUTHOR_NAME: "Forge", GIT_AUTHOR_EMAIL: "forge@localhost" },
        ...{ GIT_COMMITTER_NAME: "Forge", GIT_COMMITTER_EMAIL: "forge@localhost" },
        ...{ HOME: checkout, LC_ALL: "C", PATH: process.env.PATH },
      },
      ...{ maxBuffer: 50_000_000, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 },
      encoding: "utf8",
    }).trim();
  const format = baseSha.length === 64 ? "sha256" : "sha1";
  git("init", "--quiet", "--template=", `--object-format=${format}`);
  try {
    git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--depth=1", source, baseSha);
  } catch {
    throw new ExplainedError(
      `The commit ${baseSha} is not in ${source}. Run \`git fetch\` there, and start again.`,
    );
  }
  try {
    // Git refuses names that lead out of the folder or into its own one.
    const safe = ["-c", "core.protectHFS=true", "-c", "core.protectNTFS=true"];
    git(...safe, "checkout", "--quiet", "--detach", baseSha);
  } catch {
    throw new ExplainedError(
      `Git cannot write the files of the commit ${baseSha}. It can have a name that is not safe, or the disk is full. Solve this and start again.`,
    );
  }
  return git;
}

/** The same with a patch in a commit on top, whose id it gives. */
export function checkOutPatch(
  input: Parameters<typeof checkOut>[0] & { patchFile: string },
): string {
  const git = checkOut(input);
  git("apply", "--index", "--whitespace=nowarn", input.patchFile);
  git("commit", "--quiet", "--no-verify", "--no-gpg-sign", "--message", "candidate");
  return git("rev-parse", "HEAD");
}

/** Makes the folder of a new attempt, with one commit of `source` in it. */
export function prepareWorkspace(input: {
  data: string;
  id: AttemptId;
  source: string;
  baseSha: string;
}): Workspace {
  const { data, id, source, baseSha } = input;
  const workspace = workspaceOf(data, id);
  const { root, checkout, results } = workspace;
  mkdirSync(attemptsFolder(data), { recursive: true, mode: 0o700 });
  // Fails when it exists, so two attempts never get the same one.
  mkdirSync(root, { mode: 0o700 });
  try {
    mkdirSync(checkout);
    mkdirSync(results);
    checkOut({ source, baseSha, checkout });
    return workspace;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** Removes a folder in which code of a project ran. That can take away the right to look into it. */
export function removeTree(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // It follows no link, so nothing outside the folder changes.
    spawnSync("chmod", ["-R", "u+rwX", "--", folder], { stdio: "ignore" });
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Removes the folder of one attempt. It is fine when it is gone already. */
export function disposeWorkspace(data: string, id: AttemptId): void {
  removeTree(workspaceOf(data, id).root);
}
