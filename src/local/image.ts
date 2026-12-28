import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { download, type Pin } from "./download.js";

const NAME = "library/node";
/** `node:24-bookworm-slim` of 2026-12-19, by content, so the same files run on every computer. */
export const IMAGE: Partial<Record<NodeJS.Architecture, Pin>> = {
  x64: "sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0",
  arm64: "sha256:d7c0d0e26a08caae4633b9be54935402065f0fa12746fbeabc4ce59a2e19c365",
};
const REGISTRY = `https://registry-1.docker.io/v2/${NAME}`;
const TOKEN = `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${NAME}:pull`;
const MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const MAX_LAYER = 500_000_000;

const manifestSchema = z.object({
  layers: z
    .array(
      z.object({
        mediaType: z.literal("application/vnd.oci.image.layer.v1.tar+gzip"),
        digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
        size: z.int().positive().max(MAX_LAYER),
      }),
    )
    .min(1)
    .max(50),
});

/** Where the files of the image are, or will be. */
export function imageFolder(data: string, arch: NodeJS.Architecture = process.arch): string {
  const pin = IMAGE[arch];
  if (!pin) {
    throw new ExplainedError(`Forge has no worker for a "${arch}" processor. Use x64 or arm64.`);
  }
  return join(data, "images", pin.slice("sha256:".length));
}

export const hasImage = (data: string, arch?: NodeJS.Architecture): boolean =>
  existsSync(imageFolder(data, arch));

/** Gets the image once. A stop in the middle leaves nothing that looks complete. */
export async function installImage(input: {
  data: string;
  fetch: typeof fetch;
  arch?: NodeJS.Architecture;
  pin?: Pin;
}): Promise<string> {
  const { data, arch = process.arch, fetch } = input;
  const target = imageFolder(data, arch);
  if (existsSync(target)) return target;
  mkdirSync(dirname(target), { recursive: true });
  const temp = mkdtempSync(join(dirname(target), "new-"));
  try {
    const root = join(temp, "root");
    mkdirSync(root);
    const headers = { Authorization: `Bearer ${await tokenFrom(fetch)}` };
    const manifest = join(temp, "manifest.json");
    const pin = input.pin ?? (IMAGE[arch] as Pin);
    await download({
      ...{ fetch, url: `${REGISTRY}/manifests/${pin}`, file: manifest, pin, maxBytes: 100_000 },
      headers: { ...headers, Accept: MANIFEST },
    });
    const { layers } = manifestSchema.parse(JSON.parse(readFileSync(manifest, "utf8")));
    const files = await Promise.all(
      layers.map(async ({ digest, size }, i) => {
        const file = join(temp, `layer-${i}`);
        const url = `${REGISTRY}/blobs/${digest}`;
        await download({ fetch, url, headers, file, pin: digest as Pin, maxBytes: size });
        return file;
      }),
    );
    // One after the other, because each one changes what the ones before it left.
    for (const file of files) await addLayer(file, root);
    renameSync(root, target);
    return target;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function tokenFrom(get: typeof fetch): Promise<string> {
  try {
    const response = await get(TOKEN, { signal: AbortSignal.timeout(30_000) });
    return z.object({ token: z.string() }).parse(await response.json()).token;
  } catch {
    throw new ExplainedError(
      "Docker Hub did not answer, and the image of the worker is there. Check the connection and run again.",
    );
  }
}

const GONE = ".wh.";
/** A layer names what it removes with a file ".wh.<name>". */
export async function addLayer(file: string, root: string): Promise<void> {
  const tar = (...args: string[]) =>
    promisify(execFile)("tar", args, { env: { PATH: process.env.PATH }, maxBuffer: 50_000_000 });
  const { stdout } = await tar("--list", "--gzip", `--file=${file}`);
  for (const line of stdout.split("\n")) {
    const parts = line.replace(/^\.?\//, "").split("/");
    const name = parts.pop() ?? "";
    if (!name.startsWith(GONE)) continue;
    const folder = join(root, ...parts);
    if (!existsSync(folder)) continue;
    // A link in the image could lead out of it.
    const path = relative(realpathSync(root), realpathSync(folder));
    if (path.startsWith("..") || name.includes("..") || name === `${GONE}${GONE}.opq`) {
      throw new ExplainedError("The image of the worker has a layer that Forge does not support.");
    }
    rmSync(join(folder, name.slice(GONE.length)), { recursive: true, force: true });
  }
  await tar(
    ...["--extract", "--gzip", `--file=${file}`, `--directory=${root}`],
    // This person owns the files, and no device or program with more rights comes in.
    ...["--no-same-owner", "--no-same-permissions", `--exclude=${GONE}*`, "--exclude=dev/*"],
  );
}
