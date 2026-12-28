import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Pin } from "./download.js";
import { hasImage, imageFolder, installImage } from "./image.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-image-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const pinOf = (bytes: Buffer | string): Pin =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

let count = 0;
function layer(files: Record<string, string>, more?: (folder: string) => void): Buffer {
  const folder = join(root, `files-${count++}`);
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  more?.(folder);
  return execFileSync("tar", ["--create", "--gzip", `--directory=${folder}`, "."]);
}

/** A registry with one image, and what was asked from it. */
function registry(layers: Buffer[], change: Record<string, Buffer> = {}) {
  const manifest = JSON.stringify({
    layers: layers.map((bytes) => ({
      mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
      ...{ digest: pinOf(bytes), size: bytes.length },
    })),
  });
  const files = new Map<string, Buffer | string>([
    [`manifests/${pinOf(manifest)}`, manifest],
    ...layers.map((bytes) => [`blobs/${pinOf(bytes)}`, bytes] as const),
    ...Object.entries(change),
  ]);
  const get = (async (url: string) => {
    if (url.startsWith("https://auth.docker.io/")) return Response.json({ token: "t" });
    const body = files.get(url.split("/v2/library/node/")[1] ?? "");
    return body === undefined
      ? new Response("", { status: 404 })
      : new Response(typeof body === "string" ? body : new Uint8Array(body));
  }) as typeof fetch;
  return { fetch: get, pin: pinOf(manifest), data: root, arch: "x64" as const };
}

it("AC1 of #221 puts the pinned image together, with what a later layer removes", async () => {
  const from = registry([
    layer({ "etc/keep": "1", "etc/old": "1", "etc/change": "1", "dir/a": "1" }),
    layer({ "etc/.wh.old": "", "etc/change": "2", ".wh.dir": "" }),
  ]);
  const folder = await installImage(from);
  expect(folder).toBe(imageFolder(root, "x64"));
  expect(readdirSync(folder)).toEqual(["etc"]);
  expect(readdirSync(join(folder, "etc")).sort()).toEqual(["change", "keep"]);
  expect(readFileSync(join(folder, "etc/change"), "utf8")).toBe("2");
  // Only the image is left, and it is not asked again.
  expect(readdirSync(join(root, "images"))).toHaveLength(1);
  const never = () => Promise.reject(new Error("asked again"));
  expect(await installImage({ ...from, fetch: never })).toBe(folder);
});

it("AC1 of #221 takes nothing that is not the pinned image", async () => {
  const good = layer({ a: "1" });
  const other = layer({ a: "2" });
  const wrongLayer = registry([good], { [`blobs/${pinOf(good)}`]: other });
  await expect(installImage(wrongLayer)).rejects.toThrow(
    /registry-1\.docker\.io: its content|larger/,
  );
  const wrongManifest = { ...registry([good]), pin: pinOf("x") };
  await expect(installImage(wrongManifest)).rejects.toThrow("the answer was 404");
  expect(hasImage(root, "x64")).toBe(false);
  expect(readdirSync(join(root, "images"))).toEqual([]);
});

it("never removes a file outside the image", async () => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "mine"), "x");
  const from = registry([
    layer({}, (folder) => symlinkSync(outside, join(folder, "link"))),
    layer({ "link/.wh.mine": "" }),
  ]);
  await expect(installImage(from)).rejects.toThrow("does not support");
  expect(existsSync(join(outside, "mine"))).toBe(true);
});
