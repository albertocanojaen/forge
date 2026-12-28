import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CLAUDE_VERSION, claudeFile, installClaude } from "./claude-program.js";
import type { Pin } from "./download.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-claude-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("AC1 of #225 uses the same version of Claude Code as the jobs in CI", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "../../.github/workflows/forge.yml"),
    "utf8",
  );
  const pins = [...workflow.matchAll(/@anthropic-ai\/claude-code@(\S+)/g)].map(([, one]) => one);
  expect(new Set(pins)).toEqual(new Set([CLAUDE_VERSION]));
});

it("AC1 of #224 takes only the pinned program", async () => {
  mkdirSync(join(root, "package"));
  writeFileSync(join(root, "package/claude"), "program", { mode: 0o755 });
  const packed = execFileSync("tar", ["--create", "--gzip", `--directory=${root}`, "package"]);
  const pin: Pin = `sha512-${createHash("sha512").update(packed).digest("base64")}`;
  const fetch = async () => new Response(new Uint8Array(packed));
  const input = { data: root, fetch, arch: "x64" as const };
  await expect(installClaude(input)).rejects.toThrow("not the one that Forge knows");
  expect(readdirSync(join(root, "programs"))).toEqual([]);
  const file = await installClaude({ ...input, pin });
  expect([file, readFileSync(file, "utf8")]).toEqual([claudeFile(root, "x64"), "program"]);
  expect(await installClaude({ ...input, fetch: () => Promise.reject(new Error("again")) })).toBe(
    file,
  );
});
