import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import type { z } from "zod";

/**
 * Reads a file that code of the agent could have made. Gives `undefined` when there is no file, and
 * throws when it is outside `folder`, too large, a link, behind a link or not a normal file.
 */
export function readUntrustedFile(
  folder: string,
  path: string,
  maxBytes: number,
): string | undefined {
  return readUntrustedBytes(folder, path, maxBytes)?.toString("utf8");
}

/** The same for a file that is not text. */
export function readUntrustedBytes(
  folder: string,
  path: string,
  maxBytes: number,
): Buffer | undefined {
  const root = realpathSync(folder);
  const file = join(root, path);
  if (!file.startsWith(root + sep)) throw new Error("The path is outside the folder.");
  // Looks at the file before it opens it, because opening a pipe or a device can wait for ever.
  if (!lstatSync(file, { throwIfNoEntry: false })) return undefined;
  if (realpathSync(dirname(file)) !== dirname(file)) throw new Error("The path has a link in it.");
  if (!lstatSync(file).isFile()) throw new Error("This is a link or not a normal file.");

  // Something can still replace the file after that, so the same rules hold for what is opened.
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  const handle = openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    if (!fstatSync(handle).isFile()) throw new Error("This is not a normal file.");
    const size = fstatSync(handle).size;
    if (size > maxBytes) throw new Error(`The file is larger than ${maxBytes} bytes.`);
    const buffer = Buffer.alloc(size);
    let length = 0;
    for (let read = -1; read !== 0 && length < size; length += read) {
      read = readSync(handle, buffer, length, size - length, null);
    }
    return buffer.subarray(0, length);
  } finally {
    closeSync(handle);
  }
}

/** The same for JSON of a known form. `undefined` for a file that is missing or not exactly right. */
export function readUntrustedJson<T>(
  folder: string,
  path: string,
  maxBytes: number,
  schema: z.ZodType<T>,
): T | undefined {
  try {
    return schema.parse(JSON.parse(readUntrustedFile(folder, path, maxBytes) ?? ""));
  } catch {
    return undefined;
  }
}
