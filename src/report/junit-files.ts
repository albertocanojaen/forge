import { lstatSync, opendirSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { expandBraces, nameMatcher } from "../core/junit-paths.js";
import { joinReports, parseJUnit, type TestReport } from "../core/test-report.js";
import { readUntrustedFile } from "./untrusted-file.js";

/** Code of the agent can make any number of files. `bytes` is for all reports together. */
export const JUNIT_LIMITS = { files: 500, entries: 20_000, bytes: 20_000_000 };

type Options = {
  checkout: string;
  /** `app.junit` of the base commit's `forge.yml`. */
  junit: string | string[];
  limits?: typeof JUNIT_LIMITS;
};

/**
 * Removes the reports that are there before the tests, so that they cannot count. It follows no
 * link and never throws: `readJUnitFiles` refuses an old file that is still there.
 */
export function removeJUnitFiles(options: Options) {
  try {
    const root = realpathSync(options.checkout);
    for (const path of findFiles(root, options).files) {
      const file = join(root, path);
      try {
        if (file.startsWith(root + sep) && realpathSync(dirname(file)) === dirname(file)) {
          rmSync(file, { force: true });
        }
      } catch {
        // There is no such folder, or a folder has the name of the report.
      }
    }
  } catch {
    // There are too many files, or a folder cannot be read.
  }
}

export type JUnitFiles = {
  /** All reports as one, or `undefined` when there is none. */
  report: TestReport | undefined;
  /** The paths without "*" that do not exist. */
  missing: string[];
  /** The folders that a "*" stands for and that hold no report. */
  empty: string[];
};

/**
 * Reads all reports. Throws when one of them cannot be used, because the tests in it could be the
 * ones that failed.
 */
export function readJUnitFiles(options: Options & { since: number }): JUnitFiles {
  const { checkout, since, limits = JUNIT_LIMITS } = options;
  const root = realpathSync(checkout);
  const reports = new Map<string, TestReport>();
  const { files, listed, folders } = findFiles(root, options);
  let bytes = 0;
  for (const path of files) {
    try {
      const xml = readUntrustedFile(root, path, limits.bytes - bytes);
      if (xml === undefined) continue;
      if (lstatSync(join(root, path)).ctimeMs <= since) {
        throw new Error("The file is older than the tests.");
      }
      bytes += Buffer.byteLength(xml);
      reports.set(path, parseJUnit(xml));
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const read = [...reports.keys()];
  return {
    report: read.length > 0 ? joinReports([...reports.values()]) : undefined,
    missing: listed.filter((path) => !reports.has(path)),
    empty: folders.filter((folder) => !read.some((path) => path.startsWith(folder + sep))),
  };
}

/**
 * The `files` that `junit` stands for, inside the checkout; they may not exist. `listed` are those
 * without a "*", and `folders` are the ones that a "*" stands for.
 */
function findFiles(root: string, { junit, limits = JUNIT_LIMITS }: Options) {
  const found = new Set<string>();
  const folders = new Set<string>();
  let entries = 0;

  const walk = (path: string) => {
    const parts = path.split("/");
    const at = parts.findIndex((part) => part.includes("*"));
    if (at === -1) {
      found.add(join(path));
      if (found.size > limits.files) {
        throw new Error(`More than ${limits.files} files match app.junit.`);
      }
      return;
    }
    const folder = join(...parts.slice(0, at), ".");
    const rest = parts.slice(at + 1);
    if (!isFolder(join(root, folder))) return;
    if (realpathSync(join(root, folder)) !== join(root, folder)) {
      throw new Error(`${folder}: The path has a link in it.`);
    }
    const matches = nameMatcher(parts[at] ?? "");
    const handle = opendirSync(join(root, folder));
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (++entries > limits.entries) {
          throw new Error(`The folders of app.junit have more than ${limits.entries} entries.`);
        }
        if (!matches(entry.name)) continue;
        const next = join(folder, entry.name);
        // A link to a folder goes on, so that a report behind it is refused and not left out.
        if (rest.length > 0) {
          if (!isFolder(join(root, next))) continue;
          folders.add(next);
        }
        walk([next, ...rest].join("/"));
      }
    } finally {
      handle.closeSync();
    }
  };
  const paths = [junit].flat().flatMap(expandBraces);
  for (const path of paths) walk(path);
  const listed = new Set(paths.filter((path) => !path.includes("*")).map((path) => join(path)));
  return { files: [...found].sort(), listed: [...listed], folders: [...folders].sort() };
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    // Also a link that leads nowhere. Any other error could hide a report.
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return false;
    throw error;
  }
}
