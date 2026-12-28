import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { READY_LABEL } from "../core/gate.js";
import type { Change, Link } from "../core/protected-paths.js";

export type Git = ReturnType<typeof createGit>;

/** In a commit that came from the computer of a person. */
export const LOCAL_RUN = "Forge-Local-Run";

const BOT = {
  name: "github-actions[bot]",
  email: "41898282+github-actions[bot]@users.noreply.github.com",
};

/**
 * Git in `folder`, a new bare repo. There is never a checkout, and no config, hook or filter from
 * this machine or from the repo is used, so git runs nothing that somebody else wrote.
 */
export function createGit(folder: string, url: string, token: string) {
  const config = (entries: [string, string][]) => ({
    GIT_CONFIG_COUNT: String(entries.length),
    ...Object.fromEntries(
      entries.flatMap(([key, value], i) => [
        [`GIT_CONFIG_KEY_${i}`, key],
        [`GIT_CONFIG_VALUE_${i}`, value],
      ]),
    ),
  });
  const settings: [string, string][] = [
    ["core.hooksPath", "/dev/null"],
    ["core.protectHFS", "true"],
    ["core.protectNTFS", "true"],
    ["gc.auto", "0"],
    ["http.followRedirects", "false"],
    ["maintenance.auto", "false"],
    // A rename must not move a change of the agent to another path.
    ["merge.directoryRenames", "false"],
    ["merge.renames", "false"],
  ];
  // Only the calls to GitHub get the token, and never as an argument or in a file.
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  const login: [string, string] = [`http.${url}.extraHeader`, `Authorization: Basic ${basic}`];

  function call(args: string[], entries = settings, okCodes = [0]) {
    const result = spawnSync("git", args, {
      cwd: folder,
      env: {
        ...config(entries),
        GIT_ALLOW_PROTOCOL: "https:file",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_AUTHOR_EMAIL: BOT.email,
        GIT_AUTHOR_NAME: BOT.name,
        GIT_COMMITTER_EMAIL: BOT.email,
        GIT_COMMITTER_NAME: BOT.name,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_DIR: folder,
        GIT_TERMINAL_PROMPT: "0",
        HOME: folder,
        LC_ALL: "C",
        PATH: process.env.PATH,
      },
      encoding: "utf8",
      maxBuffer: 200_000_000,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 600_000,
    });
    if (result.error || result.status === null || !okCodes.includes(result.status)) {
      const details = result.error?.message ?? result.stderr.trim().slice(-500);
      // As JSON, so git output cannot start a line that GitHub Actions reads as a command.
      throw new Error(
        `git ${args[0]} failed: ${JSON.stringify(details)}. Run the job again. If that does not help, remove the label ${READY_LABEL} and add it again.`,
      );
    }
    return { stdout: result.stdout, status: result.status };
  }
  const git = (...args: string[]) => call(args).stdout;
  const remote = (...args: string[]) => call(args, [...settings, login]).stdout;
  const parts = (output: string) => output.split("\0").filter(Boolean);
  const entries = (commit: string, ...paths: string[]) =>
    parts(git("ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths)).map((line) => {
      const [info = "", ...path] = line.split("\t");
      const [mode = "", , id = ""] = info.split(" ");
      return { mode, id, path: path.join("\t") };
    });

  return {
    init(sha: string) {
      const format = sha.length === 64 ? "sha256" : "sha1";
      git("init", "--quiet", "--bare", "--template=", `--object-format=${format}`, folder);
    },
    /** The last commit of a branch on GitHub, or `undefined` when there is no such branch. */
    remoteTip(branch: string): string | undefined {
      const ref = `refs/heads/${branch}`;
      const lines = remote("ls-remote", url, ref).split("\n");
      return lines.map((line) => line.split("\t")).find(([, name]) => name === ref)?.[0];
    },
    fetch(commits: string[], { history }: { history: boolean }) {
      const depth = history ? [] : ["--depth=1"];
      remote("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", ...depth, url, ...commits);
    },
    /** Never forces, so GitHub refuses the push when somebody pushed in the meantime. */
    push(commit: string, branch: string) {
      remote("push", "--quiet", "--no-verify", url, `${commit}:refs/heads/${branch}`);
    },
    readFile(commit: string, path: string): string | undefined {
      const entry = entries(commit, path)[0];
      if (!entry) return undefined;
      if (!entry.mode.startsWith("100") || entry.path !== path) {
        throw new Error(`${path} is not a normal file. Replace it with one and run again.`);
      }
      return git("cat-file", "blob", entry.id);
    },
    /** The text of a file, "" when it is a link or not a text, or `undefined` when it is not there. */
    text(commit: string, path: string): string | undefined {
      const entry = entries(commit, path).find((one) => one.path === path);
      if (!entry) return undefined;
      if (!entry.mode.startsWith("100")) return "";
      const text = git("cat-file", "blob", entry.id);
      return text.includes("\0") ? "" : text;
    },
    /** The paths that a patch names, also those that git refuses to apply. */
    patchPaths(file: string): string[] {
      const names = parts(git("apply", "--numstat", "-z", file)).map((line) =>
        line.split("\t").slice(2).join("\t"),
      );
      // Git lists only the new name of a rename or copy.
      const from = readFileSync(file, "utf8").matchAll(/^(?:rename|copy) from (.+)$/gm);
      return [...names, ...[...from].map(([, name = ""]) => name)];
    },
    /** The tree of `base` with the patch applied. Works on the index only. */
    applyPatch(base: string, file: string): string {
      git("read-tree", base);
      git("apply", "--cached", "--whitespace=nowarn", file);
      return git("write-tree").trim();
    },
    /** The other way around. Git writes the file itself, because a patch can hold any bytes. */
    writePatch(from: string, to: string, file: string) {
      const format = ["--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv"];
      git("diff", ...format, `--output=${file}`, from, to);
    },
    changes(from: string, to: string): Change[] {
      const output = parts(git("diff-tree", "-r", "-z", "--raw", "--no-renames", from, to));
      const changes: Change[] = [];
      for (let i = 0; i < output.length; i += 2) {
        changes.push({ mode: output[i]?.split(" ")[1] ?? "", path: output[i + 1] ?? "" });
      }
      return changes;
    },
    files(commit: string): { paths: string[]; links: Link[] } {
      const all = entries(commit);
      const links = all.filter(({ mode }) => mode === "120000");
      return {
        paths: all.map(({ path }) => path),
        links: links.map(({ path, id }) => ({ path, target: git("cat-file", "blob", id) })),
      };
    },
    commit(tree: string, parents: string[], message: string): string {
      const args = parents.flatMap((parent) => ["-p", parent]);
      return git("commit-tree", tree, ...args, "-m", message).trim();
    },
    /** The local run that made a commit, or "" for one of CI. */
    localRunOf: (commit: string) =>
      git("log", "-1", `--format=%(trailers:key=${LOCAL_RUN},valueonly)`, commit).trim(),
    /** When it was made, in milliseconds. */
    dateOf: (commit: string) => Number(git("log", "-1", "--format=%ct", commit)) * 1_000,
    /** The commits in the history of `tip` that Forge made with this trailer, newest first. */
    ownCommits(tip: string, key: string, value: string): { id: string; parents: string[] }[] {
      const format = `--format=%H%x09%P%x09%ce%x09%(trailers:key=${key},valueonly,separator=%x2C)`;
      return git("log", "--topo-order", format, tip)
        .split("\n")
        .map((line) => line.split("\t"))
        .filter(([, , email, trailer]) => email === BOT.email && trailer === value)
        .map(([id = "", parents = ""]) => ({ id, parents: parents.split(" ") }));
    },
    /** Puts the changes from `base` to `theirs` on top of `ours`. */
    merge(base: string, ours: string, theirs: string): { tree: string; conflicts: string[] } {
      const flags = ["--write-tree", "-z", "--name-only", "--no-messages", `--merge-base=${base}`];
      const { stdout, status } = call(["merge-tree", ...flags, ours, theirs], settings, [0, 1]);
      const [tree = "", ...conflicts] = parts(stdout);
      if (status === 1 && conflicts.length === 0) {
        throw new Error("git merge-tree gave no clear answer. Run the job again.");
      }
      return { tree, conflicts };
    },
    mergeBases: (a: string, b: string) =>
      call(["merge-base", "--all", a, b], settings, [0, 1]).stdout.split("\n").filter(Boolean),
    isAncestor: (old: string, commit: string) =>
      call(["merge-base", "--is-ancestor", old, commit], settings, [0, 1]).status === 0,
    parentsOf: (commit: string) => git("rev-parse", `${commit}^@`).split("\n").filter(Boolean),
    treeOf: (commit: string) => git("rev-parse", `${commit}^{tree}`).trim(),
  };
}
