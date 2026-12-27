import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { ExplainedError } from "../core/failure.js";
import { type Call, countCalls, type LoggedCall, readLine } from "../core/sessions.js";

/** Where Claude Code keeps the logs of its sessions. */
export function sessionsFolder(environment: NodeJS.ProcessEnv): string {
  const { CLAUDE_CONFIG_DIR: folder = "" } = environment;
  return join(isAbsolute(folder) ? folder : join(homedir(), ".claude"), "projects");
}

/** Which repo of GitHub a folder of this computer has, in small letters. */
export type RepoOf = (folder: string) => Promise<string | undefined>;
export const repoOfFolder: RepoOf = (folder) =>
  new Promise((resolve) => {
    execFile("git", ["-C", folder, "remote", "get-url", "origin"], { timeout: 5_000 }, (_, out) => {
      const [, repo] = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/.exec(out) ?? [];
      resolve(repo?.toLowerCase());
    });
  });

type Options = { folder: string; repoOf: RepoOf };

/** The tokens of the sessions for one repo. Only `Call` stays of a log, and the count of lines. */
export async function readSessions({ folder, repoOf }: Options, repo: string, since: number) {
  const known = new Map<string, Promise<string | undefined>>();
  const find = (path: string) => {
    const found = known.get(path) ?? repoOf(path);
    known.set(path, found);
    return found;
  };
  // A log has several lines for one answer, and a continued session can repeat old ones.
  const calls = new Map<string, Call>();
  let skipped = 0;
  for (const file of await filesIn(folder, since)) {
    const logged: LoggedCall[] = [];
    for await (const line of linesOf(file)) {
      const read = readLine(line);
      if (read === "unknown") skipped++;
      else if (read) logged.push(read);
    }
    // A worktree can be gone. Then the other folders of the same session say the repo.
    let last: string | undefined;
    for (const { folder } of logged) last ??= await find(folder);
    for (const { id, folder, call } of logged) {
      last = (await find(folder)) ?? last;
      if (call.at >= since && last === repo.toLowerCase()) calls.set(id, call);
    }
  }
  return { ...countCalls([...calls.values()]), skipped };
}

/** Not with `readline`, which also ends a line at U+2028, and that can be inside a text. */
async function* linesOf(file: string) {
  let parts: string[] = [];
  for await (const chunk of createReadStream(file, "utf8")) {
    const [first = "", ...others] = String(chunk).split("\n");
    parts.push(first);
    for (const next of others) {
      yield parts.join("");
      parts = [next];
    }
  }
  yield parts.join("");
}

async function filesIn(folder: string, since: number): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder, { recursive: true });
  } catch {
    throw new ExplainedError(
      `Forge cannot read ${folder}, where Claude Code keeps its sessions. Use Claude Code once on this computer, or start Forge with the same CLAUDE_CONFIG_DIR.`,
    );
  }
  const files = names.filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name));
  // Older files have nothing from this time.
  const times = await Promise.all(files.map(async (file) => (await stat(file)).mtimeMs));
  return files.filter((_, index) => (times[index] ?? 0) >= since);
}
