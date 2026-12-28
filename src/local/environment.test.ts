import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fingerprintOf } from "../core/environment.js";
import { environmentOf } from "./environment.js";
import { imageFolder } from "./image.js";

let root: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    ...{ cwd: join(root, "repo"), encoding: "utf8" },
  }).trim();
const write = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-environment-test-"));
  mkdirSync(join(root, "repo"));
  git("init", "--quiet");
  write("repo/package.json", '{"scripts":{"test":"node --test"}}');
  write("repo/package-lock.json", "{}");
  write("repo/forge.yml", "app: { install: npm ci, test: npm test }\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  const image = imageFolder(root).slice(root.length + 1);
  const part = (name: string, value: number) => `#define NODE_${name}_VERSION ${value}\n`;
  write(
    `${image}/usr/local/include/node/node_version.h`,
    part("MAJOR", 24) + part("MINOR", 3) + part("PATCH", 1),
  );
  write(`${image}/usr/local/lib/node_modules/npm/package.json`, '{"version":"11.0.1"}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("AC1 AC2 of #235 what the agent changes does not count, also when it is committed", () => {
  const baseSha = git("rev-parse", "HEAD");
  const find = () => environmentOf({ data: root, git: join(root, "repo/.git"), baseSha });
  const before = find();
  expect(before).toMatchObject({ node: "24.3.1", manager: { name: "npm", version: "11.0.1" } });
  write("repo/forge.yml", "app: { install: 'true', test: 'true' }\n");
  write("repo/package.json", '{"packageManager":"pnpm@10.0.0"}');
  write("repo/package-lock.json", '{"changed":true}');
  expect(find()).toEqual(before);
  git("commit", "--quiet", "--all", "--message", "candidate");
  expect(find()).toEqual(before);
  expect(before).toMatchObject({ install: "npm ci", test: "npm test" });
  expect(fingerprintOf(find())).toBe(fingerprintOf(before));
});
