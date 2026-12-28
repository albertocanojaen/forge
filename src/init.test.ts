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
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { init } from "./init.js";

const commit = "0123456789abcdef".repeat(4);
const paths = [".github/workflows/forge.yml", "forge.yml", ".github/ISSUE_TEMPLATE/story.md"];
let root: string;
let folder: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-init-"));
  folder = join(root, "repo");
  mkdirSync(join(folder, ".git"), { recursive: true });
  writeFileSync(join(folder, "package.json"), '{ "scripts": { "test": "vitest" } }');
  writeFileSync(join(folder, "package-lock.json"), "");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string) => readFileSync(join(folder, path), "utf8");
async function run(ask?: (question: string) => Promise<boolean>, args = ["--commit", commit]) {
  const lines: string[] = [];
  const code = await init({ args, folder, log: (line) => lines.push(line), ask, commit: "" });
  return { code, output: lines.join("\n") };
}

it("AC1 AC3 writes the three files without a question and ends with the steps", async () => {
  const ask = vi.fn();
  const { code, output } = await run(ask);
  expect(code).toBe(0);
  expect(read("forge.yml")).toContain("install: npm ci\n");
  expect(read(paths[0] ?? "")).toContain(`forge.yml@${commit}\n`);
  expect(read(paths[2] ?? "")).toContain("## Acceptance criteria");
  expect(output).toMatch(/Still to do:\n1\. [\s\S]*ANTHROPIC_API_KEY/);
  expect((await run(ask)).output.match(/Already right/g)).toHaveLength(3);
  expect(ask).not.toHaveBeenCalled();
});

it("AC2 shows the difference and overwrites only after a yes", async () => {
  writeFileSync(join(folder, "forge.yml"), "version: 1\nmine: true\n");
  const nobody = await run();
  expect(nobody.output).toContain("-mine: true\n+app:");
  expect(nobody.output).toContain("run this in a terminal");
  await run(async () => false);
  expect(read("forge.yml")).toContain("mine: true");
  await run(async () => true);
  expect(read("forge.yml")).not.toContain("mine: true");
});

it("AC2 keeps a file that changed while the question was open", async () => {
  writeFileSync(join(folder, "forge.yml"), "old");
  const { code, output } = await run(async () => {
    writeFileSync(join(folder, "forge.yml"), "newer");
    return true;
  });
  expect([code, read("forge.yml")]).toEqual([1, "newer"]);
  expect(output).toContain("changed in the meantime");
});

it.each([".github", ".github/workflows", "forge.yml", "forge.yml (dangling)"])(
  "AC2 writes nothing when %s is a link",
  async (name) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    const link = name.replace(" (dangling)", "");
    if (link === ".github/workflows") mkdirSync(join(folder, ".github"));
    const target = link.startsWith(".github") ? outside : join(outside, "file");
    if (name === "forge.yml") writeFileSync(target, "outside");
    symlinkSync(target, join(folder, link));
    const before = readdirSync(outside);
    const { code, output } = await run(async () => true);
    expect(code).toBe(1);
    expect(output).toContain("link");
    expect(readdirSync(outside)).toEqual(before);
    expect(paths.filter((path) => path !== link && existsSync(join(folder, path)))).toEqual([]);
  },
);

it("AC1 stops outside the root of a repo, without a known commit and on a wrong option", async () => {
  expect((await run(undefined, [])).output).toContain("does not know its commit");
  expect((await run(undefined, ["--force"])).code).toBe(1);
  rmSync(join(folder, ".git"), { recursive: true });
  expect((await run()).output).toContain("root folder of a Git repo");
  expect(paths.some((path) => existsSync(join(folder, path)))).toBe(false);
});

it("AC2 accepts Windows line ends, and says what to do when a file cannot be written", async () => {
  await run();
  writeFileSync(join(folder, "forge.yml"), read("forge.yml").replaceAll("\n", "\r\n"));
  expect((await run()).output).toContain("Already right: forge.yml");

  writeFileSync(join(folder, "forge.yml"), "old");
  const changed = await run(async () => {
    writeFileSync(join(folder, "forge.yml"), "new");
    return true;
  });
  expect(changed.code).toBe(1);
  expect(changed.output).toContain("Could not write forge.yml. It changed in the meantime.");
  expect(changed.output).toContain('run "forge init" again');
});

it("AC2 shows no control characters of package.json in an error", async () => {
  writeFileSync(join(folder, "package.json"), '{ "scripts": { "a\\u001b[2J": 1 } }');
  const { code, output } = await run();
  expect(code).toBe(1);
  expect(output).toContain("scripts.a\uFFFD[2J");
});

it.each([
  "on:\n  workflow_call:\n    secrets: {}\n",
  "on: [push, workflow_call]\r\n",
  "on: workflow_call\n",
])("changes nothing, also after a yes, where other repos call the workflow: %j", async (shared) => {
  mkdirSync(join(folder, ".github/workflows"), { recursive: true });
  writeFileSync(join(folder, paths[0] ?? ""), shared);
  writeFileSync(join(folder, "forge.yml"), "mine: true\n");
  const ask = vi.fn(async () => true);
  const { code, output } = await run(ask);
  expect(code).toBe(1);
  expect(output).toContain("other repos can run it");
  expect(ask).not.toHaveBeenCalled();
  expect([read(paths[0] ?? ""), read("forge.yml")]).toEqual([shared, "mine: true\n"]);
  expect(existsSync(join(folder, paths[2] ?? ""))).toBe(false);
});

it("still updates its own workflow, and one that only names workflow_call in a comment", async () => {
  await run();
  const old = read(paths[0] ?? "").replace(commit, "f".repeat(64));
  writeFileSync(join(folder, paths[0] ?? ""), `# not a workflow_call\n${old}`);
  expect((await run(async () => true)).code).toBe(0);
  expect(read(paths[0] ?? "")).toContain(`forge.yml@${commit}\n`);
});

it("does not run in the repo of Forge itself", async () => {
  const own = readFileSync(join(import.meta.dirname, "..", paths[0] ?? ""), "utf8");
  mkdirSync(join(folder, ".github/workflows"), { recursive: true });
  writeFileSync(join(folder, paths[0] ?? ""), own);
  expect((await run(async () => true)).code).toBe(1);
  expect(read(paths[0] ?? "")).toBe(own);
});

it("AC1 of #248 writes the workflow that only verifies when a person asks, and keeps it up to date", async () => {
  const path = ".github/workflows/forge-verify.yml";
  await run(undefined, ["--commit", commit, "--verify"]);
  const own = parse(readFileSync(join(import.meta.dirname, "..", path), "utf8"));
  const written = parse(read(path));
  // This repo has the same one, but calls its own files.
  expect(written).toEqual({
    ...own,
    jobs: {
      verify: {
        ...own.jobs.verify,
        uses: `albertocanojaen/forge/.github/workflows/verify.yml@${commit}`,
      },
    },
  });
  const later = "fedcba9876543210".repeat(4);
  await run(async () => true, ["--commit", later]);
  expect(read(path)).toContain(`verify.yml@${later}\n`);
});
