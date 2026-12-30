import { execFile } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ExplainedError } from "../core/failure.js";

type Options = { url: string; sha: string; token: string; folder: string };
export type CopyRepo = (options: Options) => Promise<void>;

/**
 * Git in a folder that uses no hook, filter or setting of this computer or of the repo. `url` gets the
 * login, never as an argument or in a file.
 */
function gitIn({ url, token, folder }: Omit<Options, "sha">) {
  const settings: [string, string][] = [
    ["core.hooksPath", "/dev/null"],
    ["core.fsmonitor", "false"],
    ["core.symlinks", "false"],
    ["core.protectHFS", "true"],
    ["core.protectNTFS", "true"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["http.followRedirects", "false"],
  ];
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  // Only the call to GitHub gets it, and never as an argument or in a file.
  const login: [string, string] = [`http.${url}.extraHeader`, `Authorization: Basic ${basic}`];
  const git = (args: string[], entries = settings) =>
    new Promise<void>((resolve, reject) => {
      const env = {
        GIT_CONFIG_COUNT: String(entries.length),
        ...Object.fromEntries(
          entries.flatMap(([key, value], i) => [
            [`GIT_CONFIG_KEY_${i}`, key],
            [`GIT_CONFIG_VALUE_${i}`, value],
          ]),
        ),
        ...{ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1" },
        ...{ GIT_ALLOW_PROTOCOL: "https:file", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        ...{ GIT_DIR: join(folder, ".git"), GIT_WORK_TREE: folder },
        ...{ HOME: folder, PATH: process.env.PATH },
      };
      execFile("git", args, { cwd: folder, env, timeout: 300_000 }, (error, _out, stderr) => {
        if (!error) return resolve();
        const why = JSON.stringify((stderr.trim() || error.message).slice(-300));
        reject(new ExplainedError(`git ${args[0]} failed: ${why}. Try again.`));
      });
    });
  return { git, withLogin: [...settings, login] };
}

/** Gets one commit without its history, into the folder `.git` there. It is fine when it is there. */
export async function fetchCommit(options: Options): Promise<void> {
  const { url, sha, folder } = options;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { git, withLogin } = gitIn(options);
  const format = sha.length === 64 ? "sha256" : "sha1";
  await git(["init", "--quiet", "--template=", `--object-format=${format}`]);
  const flags = ["--quiet", "--no-tags", "--no-recurse-submodules", "--depth=1"];
  // The name keeps the commit there, and Git then asks only for what is new in the next one.
  await git(["fetch", ...flags, url, `+${sha}:refs/forge/${sha}`], withLogin);
}

/**
 * The files of one commit, without its history. No hook, filter or setting of this computer or of
 * the repo is used, a link becomes a small text file, and the login is not in the copy.
 */
export const copyRepo: CopyRepo = async (options) => {
  const { sha, folder } = options;
  await fetchCommit(options);
  await gitIn(options).git(["checkout", "--quiet", "--detach", sha]);
  rmSync(join(folder, ".git"), { recursive: true, force: true });
};
