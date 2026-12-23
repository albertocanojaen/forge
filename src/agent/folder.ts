import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { ExplainedError } from "../core/failure.js";
import { readUntrustedBytes } from "../report/untrusted-file.js";

export type AgentFile = {
  path: string;
  /** Another number after every change. */
  changed: number;
};
export type AgentFiles = {
  files: AgentFile[];
  /** There are more files than those. */
  cut: boolean;
};

/** The page asks every two seconds, so this may not take long in any folder. */
const MAX_ENTRIES = 300;
const MAX_BYTES = 1_000_000;
/** Many files that nobody reads. */
const SKIPPED = [".git", "node_modules"];

/** The files that an agent wrote, those near the top first. Never follows a link. */
export function listFiles(root: string): AgentFiles {
  const files: AgentFile[] = [];
  const folders = [""];
  let left = MAX_ENTRIES;
  let cut = false;
  // It grows while it is read.
  for (const folder of folders) {
    let entries: ReturnType<typeof opendirSync>;
    try {
      // A folder can become a link, or go away, while this runs.
      if (!lstatSync(join(root, folder)).isDirectory()) continue;
      entries = opendirSync(join(root, folder));
    } catch {
      continue;
    }
    try {
      for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
        if (left === 0) return { files: sorted(files), cut: true };
        left -= 1;
        const path = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (SKIPPED.includes(entry.name)) cut = true;
          else folders.push(path);
        } else if (entry.isFile()) {
          const found = lstatSync(join(root, path), { throwIfNoEntry: false });
          if (found) files.push({ path, changed: found.mtimeMs });
        }
      }
    } finally {
      entries.closeSync();
    }
  }
  return { files: sorted(files), cut };
}

const sorted = (files: AgentFile[]) =>
  files.sort((a, b) => a.path.localeCompare(b.path, "en", { numeric: true }));

/** Never a link, or something outside the folder. */
export function readAgentFile(root: string, path: string): Buffer {
  let reason = "It is gone.";
  try {
    const bytes = readUntrustedBytes(root, path, MAX_BYTES);
    if (bytes) return bytes;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  throw new ExplainedError(`Forge cannot show ${path}. ${reason}`);
}
