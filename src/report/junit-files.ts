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
 * link and never throws: `readJUnitFiles` refuses an old file that is still there. Gives the paths
 * where the tests should write their reports, with a "*" where that is unclear.
 */
export function removeJUnitFiles(options: Options): string[] {
  try {
    const root = realpathSync(options.checkout);
    const { files, unclear } = findFiles(root, options);
    for (const path of files) {
      const file = join(root, path);
      try {
        if (file.startsWith(root + sep) && realpathSync(dirname(file)) === dirname(file)) {
          rmSync(file, { force: true });
        }
      } catch {
        // There is no such folder, or a folder has the name of the report.
      }
    }
    return [...files, ...unclear];
  } catch {
    // There are too many files, or a folder cannot be read.
    return [];
  }
}

export type JUnitFiles = {
  /** All reports as one, or `undefined` when there is none. */
  report: TestReport | undefined;
  /** The files that should be there and are not. `listed` are those without a "*" in `app.junit`. */
  missing: string[];
  listed: string[];
  /** The paths of which nobody can say if all their files are there. */
  unclear: string[];
};

/**
 * Reads all reports. Throws when one of them cannot be used, because the tests in it could be the
 * ones that failed. `expected` is what `removeJUnitFiles` gave.
 */
export function readJUnitFiles(
  options: Options & { since: number; expected: string[]; clean?: (message: string) => string },
): JUnitFiles {
  const { checkout, since, expected, limits = JUNIT_LIMITS } = options;
  const root = realpathSync(checkout);
  const reports = new Map<string, TestReport>();
  const { files, listed, unclear } = findFiles(root, options);
  let bytes = 0;
  for (const path of files) {
    try {
      const xml = readUntrustedFile(root, path, limits.bytes - bytes);
      if (xml === undefined) continue;
      if (lstatSync(join(root, path)).ctimeMs <= since) {
        throw new Error("The file is older than the tests.");
      }
      bytes += Buffer.byteLength(xml);
      reports.set(path, parseJUnit(xml, options.clean));
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const isMissing = (path: string) => !reports.has(path);
  const isUnclear = (path: string) => path.includes("*");
  return {
    report: reports.size > 0 ? joinReports([...reports.values()]) : undefined,
    missing: [...new Set([...expected, ...files])]
      .filter((path) => isMissing(path) && !isUnclear(path))
      .sort(),
    listed: listed.filter(isMissing),
    // When the tests made one folder, they may have stopped before they made another one.
    unclear: [
      ...new Set([...unclear, ...expected.filter(isUnclear)]),
      ...files.filter((path) => !expected.includes(path)),
    ],
  };
}

/**
 * The `files` that `junit` stands for, inside the checkout; they may not exist. `listed` are those
 * without a "*". `unclear` are the paths with a "*" that can stand for more than was found.
 */
function findFiles(root: string, { junit, limits = JUNIT_LIMITS }: Options) {
  const found = new Set<string>();
  const unclear: string[] = [];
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
    if (!isFolder(join(root, folder))) {
      unclear.push(path);
      return;
    }
    if (realpathSync(join(root, folder)) !== join(root, folder)) {
      throw new Error(`${folder}: The path has a link in it.`);
    }
    const matches = nameMatcher(parts[at] ?? "");
    // A "*" in the name of the file never says which files there should be.
    let isClear = false;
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
          // Also goes on with a link that leads nowhere, because it could be a package.
          if (isFolder(join(root, next)) === false) continue;
          isClear = true;
        }
        walk([next, ...rest].join("/"));
      }
    } finally {
      handle.closeSync();
    }
    if (!isClear) unclear.push(path);
  };
  const paths = [junit].flat().flatMap(expandBraces);
  for (const path of paths) walk(path);
  const listed = new Set(paths.filter((path) => !path.includes("*")).map((path) => join(path)));
  return { files: [...found].sort(), listed: [...listed], unclear };
}

/** Gives `undefined` when there is nothing, also behind a link. */
function isFolder(path: string): boolean | undefined {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    // Any other error could hide a report.
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return undefined;
    throw error;
  }
}
