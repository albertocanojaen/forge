import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SCREENSHOT_LIMITS, screenshotsSchema } from "../core/screenshots.js";
import { collectScreenshots } from "./screenshots.js";

const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-screenshots-test-"));
  mkdirSync(join(root, "checkout"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (path: string) => join(root, "checkout", path);
const write = (path: string, bytes: string | Buffer = PNG) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), bytes);
};
const target = () => join(root, "out");
function collect({ path = "evidence/", since = 0, limits = {} } = {}) {
  const options = { checkout: join(root, "checkout"), path, target: target(), since };
  const found = collectScreenshots({ ...options, limits: { ...SCREENSHOT_LIMITS, ...limits } });
  return screenshotsSchema.parse(found);
}
const reasons = (found: ReturnType<typeof collect>) =>
  Object.fromEntries(found.skipped.map(({ file, reason }) => [file, reason]));

it("AC1 copies images of each kind, also from folders, and replaces what was there", () => {
  const images = {
    "AC1 a.PNG": PNG,
    "AC2.jpg": Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    "b/AC3.gif": "GIF89a",
    "b/c/AC4-é.webp": "RIFF1234WEBPVP8 ",
  };
  for (const [name, bytes] of Object.entries(images)) write(`evidence/${name}`, bytes);
  mkdirSync(target());
  writeFileSync(join(target(), "planted.png"), "x");
  expect(collect()).toEqual({ saved: Object.keys(images), skipped: [], complete: true });
  expect(readFileSync(join(target(), "AC1 a.PNG"))).toEqual(PNG);
  expect(existsSync(join(target(), "planted.png"))).toBe(false);
});

it("AC2 gives empty lists when there is no folder", () => {
  expect(collect()).toEqual({ saved: [], skipped: [], complete: true });
  expect(collect({ path: "a/b/c" }).skipped).toEqual([]);
});

it("AC3 decides by content and extension together", () => {
  write("evidence/text.png", "hello");
  write("evidence/empty.png", "");
  write("evidence/page.html");
  write("evidence/jpeg.jpg");
  write("evidence/drawing.svg", "<svg/>");
  execFileSync("mkfifo", [at("evidence/pipe.png")]);
  const found = collect();
  expect(found.saved).toEqual([]);
  expect(found.skipped.map(({ reason }) => reason)).toEqual(Array(6).fill("not_image"));
  expect(existsSync(target())).toBe(false);
});

it("AC3 skips a file over 5 MB and takes one of exactly 5 MB", () => {
  write("evidence/a.png", Buffer.concat([PNG], 5_000_000));
  write("evidence/b.png", Buffer.concat([PNG], 5_000_001));
  const found = collect();
  expect(found.saved).toEqual(["a.png"]);
  expect(reasons(found)).toEqual({ "b.png": "too_large" });
});

it("AC3 follows no link to a file or a folder", () => {
  write("secret/a.png");
  write("evidence/good.png");
  symlinkSync("../secret/a.png", at("evidence/file.png"));
  symlinkSync("../secret", at("evidence/folder"));
  symlinkSync("nowhere", at("evidence/broken.png"));
  linkSync(at("secret/a.png"), at("evidence/hard.png"));
  const found = collect();
  expect(found.saved).toEqual(["good.png"]);
  const link = "link";
  expect(reasons(found)).toEqual({
    "broken.png": link,
    "file.png": link,
    folder: link,
    "hard.png": link,
  });
});

it("AC3 refuses a folder that is a link, behind a link, outside the repo or a file", () => {
  write("real/evidence/a.png");
  symlinkSync("real/evidence", at("evidence"));
  symlinkSync("real", at("parent"));
  expect(collect()).toMatchObject({ saved: [], skipped: [{ reason: "link" }] });
  expect(collect({ path: "parent/evidence" }).skipped).toMatchObject([{ reason: "link" }]);
  expect(collect({ path: "../checkout-2" }).skipped).toMatchObject([{ reason: "bad_folder" }]);
  expect(collect({ path: "real/evidence/a.png" }).skipped).toMatchObject([
    { reason: "bad_folder" },
  ]);
});

it("AC3 skips names that would break the upload, and cuts long ones", () => {
  const long = `${"d".repeat(150)}/${"e".repeat(150)}.png`;
  const names = [".hidden.png", ".dir/a.png", "a:b.png", "a\nb.png", "a\u200bb.png", long];
  for (const name of names) write(`evidence/${name}`);
  const found = collect();
  expect(found.saved).toEqual([]);
  expect(found.skipped.map(({ reason }) => reason)).toEqual(Array(6).fill("bad_name"));
  expect(found.skipped.map(({ file }) => file)).toContain(long.slice(0, 200));
});

it("AC3 names an old screenshot, but not other old files", () => {
  write("evidence/.gitkeep", "");
  write("evidence/AC1.png");
  expect(collect({ since: Date.now() + 1_000 })).toEqual({
    saved: [],
    skipped: [{ file: "AC1.png", reason: "old" }],
    complete: true,
  });
});

it("AC3 limits the number, the total size and the files it looks at", () => {
  for (const name of ["a", "b", "c"]) write(`evidence/${name}.png`);
  const saved = ["a.png", "b.png"];
  const skipped = [{ file: "c.png", reason: "too_many" }];
  expect(collect({ limits: { files: 2 } })).toEqual({ saved, skipped, complete: true });
  const totalBytes = PNG.length * 2;
  expect(collect({ limits: { totalBytes } })).toEqual({ saved, skipped, complete: true });
  const some = collect({ limits: { entries: 2 } });
  expect(some.complete).toBe(false);
  expect(some.saved).toHaveLength(2);
});
