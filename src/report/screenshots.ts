import { lstatSync, mkdirSync, opendirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { SCREENSHOT_LIMITS, type Screenshots, type SkipReason } from "../core/screenshots.js";
import { readUntrustedBytes } from "./untrusted-file.js";

const JPEG = /^ffd8ff/;
/** How a file with this extension must start, in hex. SVG is not here: it can hold scripts. */
const IMAGES = new Map([
  [".png", /^89504e470d0a1a0a0000000d49484452/],
  [".jpg", JPEG],
  [".jpeg", JPEG],
  [".gif", /^474946383[79]61/],
  [".webp", /^52494646.{8}57454250/],
]);

// The upload fails on these characters and leaves out names that start with a dot. The invisible
// ones could make a name look like another one.
const GOOD_NAME = /^[^."*:<>?|\\\p{C}\p{Zl}\p{Zp}][^"*:<>?|\\\p{C}\p{Zl}\p{Zp}]*$/u;

type Options = {
  checkout: string;
  /** `app.screenshots` of the base commit's `forge.yml`. */
  path: string;
  /** Where the copies go. Everything that is there now is removed. */
  target: string;
  /** When the tests started, in milliseconds. */
  since: number;
  limits?: typeof SCREENSHOT_LIMITS;
};

/**
 * Copies the screenshots that the tests made. Code of the agent wrote them, so each one is checked,
 * and one that cannot be used is skipped and named. This never throws because of such a file.
 */
export function collectScreenshots(options: Options): Screenshots {
  const { target, since, limits = SCREENSHOT_LIMITS } = options;
  const root = realpathSync(options.checkout);
  const source = resolve(join(root, options.path));
  const result: Screenshots = { saved: [], skipped: [], complete: true };
  const skip = (file: string, reason: SkipReason) => {
    result.skipped.push({ file: file.slice(0, limits.path), reason });
  };
  rmSync(target, { recursive: true, force: true });

  const problem = folderProblem(root, source);
  if (problem) skip(options.path, problem);
  if (problem !== undefined) return result;

  const files: string[] = [];
  const folders = [""];
  let entries = 0;
  // Grows while it runs.
  for (const folder of folders) {
    try {
      const handle = opendirSync(join(source, folder));
      try {
        for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
          if (++entries > limits.entries) {
            result.complete = false;
            break;
          }
          (entry.isDirectory() ? folders : files).push(join(folder, entry.name));
        }
      } finally {
        handle.closeSync();
      }
    } catch {
      skip(folder || options.path, "unreadable");
    }
    if (!result.complete) break;
  }

  let total = 0;
  /** Copies one file, or says why not. An old file that is no image is not worth a word. */
  const save = (file: string): SkipReason | undefined => {
    const start = IMAGES.get(extname(file).toLowerCase());
    const stat = lstatSync(join(source, file));
    // Also a hard link, which is another name for a file that can be anywhere.
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) return "link";
    if (stat.ctimeMs <= since) return start && "old";
    if (!start || !stat.isFile()) return "not_image";
    if (stat.size > limits.fileBytes) return "too_large";
    const names = file.split(sep);
    if (file.length > limits.path || !names.every((name) => GOOD_NAME.test(name))) {
      return "bad_name";
    }
    if (result.saved.length >= limits.files || total + stat.size > limits.totalBytes) {
      return "too_many";
    }
    const max = Math.min(limits.fileBytes, limits.totalBytes - total);
    const bytes = readUntrustedBytes(root, relative(root, join(source, file)), max);
    if (!bytes) return "unreadable";
    if (!start.test(bytes.toString("hex", 0, 16))) return "not_image";
    mkdirSync(dirname(join(target, file)), { recursive: true });
    writeFileSync(join(target, file), bytes, { flag: "wx" });
    total += bytes.length;
    result.saved.push(file);
    return undefined;
  };
  for (const file of files.sort()) {
    try {
      const reason = save(file);
      if (reason) skip(file, reason);
    } catch {
      skip(file, "unreadable");
    }
  }
  return result;
}

/** Why the folder cannot be used, "" when there is none, or `undefined` when it is fine. */
function folderProblem(root: string, source: string): SkipReason | "" | undefined {
  if (source !== root && !source.startsWith(root + sep)) return "bad_folder";
  try {
    const stat = lstatSync(source, { throwIfNoEntry: false });
    if (!stat) return "";
    if (stat.isSymbolicLink() || realpathSync(source) !== source) return "link";
    return stat.isDirectory() ? undefined : "bad_folder";
  } catch {
    return "unreadable";
  }
}
