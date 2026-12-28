import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { ExplainedError } from "../core/failure.js";
import { download, type Pin } from "./download.js";

/** The version that the jobs in CI install, so both do the same. */
export const CLAUDE_VERSION = "2.1.358";
const PINS: Partial<Record<NodeJS.Architecture, Pin>> = {
  x64: "sha512-hJzq7K+oWwLZAe6VlpCAvk2WE3ZQKybzSveBE3a+9VD5ICQHkoc+J5wu1aiabJuTafMImHES9i9CQYI6LfF1KA==",
  arm64:
    "sha512-Ygp6cwBQruDgABJMGuNqU9vzBke06TY2XnS6TWr+7LgQfiKSBwqrrTFmKCICdVQRZIw1+Z8OToxAMqvUq+caEg==",
};
const MAX_BYTES = 400_000_000;

/** The program for a worker. The Claude Code of the person, with its login, is never used. */
export const claudeFile = (data: string, arch: NodeJS.Architecture = process.arch): string =>
  join(data, "programs", `claude-code-${CLAUDE_VERSION}-${arch}`, "claude");

export async function installClaude(input: {
  data: string;
  fetch: typeof fetch;
  arch?: NodeJS.Architecture;
  pin?: Pin;
}): Promise<string> {
  const { data, fetch, arch = process.arch } = input;
  const file = claudeFile(data, arch);
  if (existsSync(file)) return file;
  const pin = input.pin ?? PINS[arch];
  if (!pin) throw new ExplainedError(`Forge has no Claude Code for a "${arch}" processor.`);
  const folder = dirname(file);
  mkdirSync(dirname(folder), { recursive: true });
  const temp = mkdtempSync(join(dirname(folder), "new-"));
  try {
    const name = `claude-code-linux-${arch}`;
    const url = `https://registry.npmjs.org/@anthropic-ai/${name}/-/${name}-${CLAUDE_VERSION}.tgz`;
    const packed = join(temp, "package.tgz");
    await download({ fetch, url, file: packed, pin, maxBytes: MAX_BYTES });
    const out = join(temp, "out");
    mkdirSync(out);
    await promisify(execFile)("tar", [
      ...["--extract", "--gzip", `--file=${packed}`, `--directory=${out}`, "--no-same-owner"],
      ...["--strip-components=1", "package/claude"],
    ]);
    renameSync(out, folder);
    return file;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
