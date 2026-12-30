import { createHash } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { ExplainedError } from "../core/failure.js";

/** The hash that a file must have, as registries write it: "sha256:<hex>" or "sha512-<base64>". */
export type Pin = `sha256:${string}` | `sha512-${string}`;

/** Puts a file on the disk, only when it is exactly the pinned one. */
export async function download(input: {
  fetch: typeof fetch;
  url: string;
  headers?: Record<string, string>;
  file: string;
  pin: Pin;
  maxBytes: number;
}): Promise<void> {
  const { url, headers = {}, file, pin, maxBytes } = input;
  const { host } = new URL(url);
  const isHex = pin.startsWith("sha256:");
  const hash = createHash(isHex ? "sha256" : "sha512");
  let bytes = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      hash.update(chunk);
      done(bytes > maxBytes ? new Error("it is larger than it should be") : null, chunk);
    },
  });
  try {
    const response = await input.fetch(url, { headers, signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error(`the answer was ${response.status}`);
    await pipeline(
      // The page reads the types of this file too, and a browser has another type of this name.
      Readable.fromWeb(response.body as ReadableStream),
      check,
      createWriteStream(file, { flags: "wx" }),
    );
    const found = isHex ? `sha256:${hash.digest("hex")}` : `sha512-${hash.digest("base64")}`;
    if (found !== pin) throw new Error("its content is not the one that Forge knows");
  } catch (error) {
    rmSync(file, { force: true });
    const why = error instanceof Error ? error.message : String(error);
    throw new ExplainedError(
      `Forge could not get a file from ${host}: ${why}. Check the connection and run again.`,
    );
  }
}
