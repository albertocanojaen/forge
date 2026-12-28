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
  const story = paths[2] ?? "";
  await run();
  writeFileSync(join(folder, story), `mine\n${read(story)}`);
  const nobody = await run();
  expect(nobody.output).toContain("\n-mine\n");
  expect(nobody.output).toContain("run this in a terminal");
  await run(async () => false);
  expect(read(story)).toContain("mine\n");
  await run(async () => true);
  expect(read(story)).not.toContain("mine\n");
});

it("AC2 keeps a file that changed while the question was open", async () => {
  await run();
  writeFileSync(join(folder, "forge.yml"), "agent: { max_usd: 1 }\n");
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

  writeFileSync(join(folder, "forge.yml"), "agent: { max_usd: 1 }\n");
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

const later = "fedcba9876543210".repeat(4);
const update = (ask = async () => true) => run(ask, ["--commit", later]);

it("AC1 of #352 keeps every setting and comment, and changes only the version", async () => {
  await run();
  const [first = "", ...rest] = read("forge.yml").split("\n");
  const mine = `${rest.join("\n")}# Ours\nagent:   { max_usd: 1 } # low\nrestrictions:\n  - { id: a, rule: No blob/${commit}/docs/MVP.md }\n`;
  writeFileSync(join(folder, "forge.yml"), `${first}\n${mine}`);
  expect((await run()).output).toContain("Already right: forge.yml");

  const { code, output } = await update();
  expect(code).toBe(0);
  expect(read("forge.yml")).toBe(`${first.replace(commit, later)}\n${mine}`);
  expect(output).not.toContain("Try these once");
});

it("AC1 of #352 adds only the commands to a file without them", async () => {
  writeFileSync(join(folder, "forge.yml"), "# Ours\nagent: { max_usd: 1 }\n");
  await update();
  expect(read("forge.yml")).toMatch(
    /^# Ours\nagent: \{ max_usd: 1 \}\napp:\n {2}install: npm ci\n/,
  );
});

it("AC2 of #352 gives the workflow for the restrictions the new version, and only there", async () => {
  const path = ".github/workflows/restrictions.yml";
  await run();
  expect(existsSync(join(folder, path))).toBe(false);
  const old = `# Ours\njobs:\n  a:\n    uses: albertocanojaen/forge/.github/workflows/check.yml@${commit}\n`;
  writeFileSync(join(folder, path), old);
  await update();
  expect(read(path)).toBe(old.replace(commit, later));
  // One of somebody else has the same name.
  writeFileSync(join(folder, path), "on: push\n");
  expect((await update()).output).not.toContain(path);
  expect(read(path)).toBe("on: push\n");
});

it("AC3 of #352 says what is wrong in the settings, and does not replace them", async () => {
  await run();
  writeFileSync(join(folder, "forge.yml"), "agent: { max_usd: many }\n");
  const { code, output } = await update();
  expect(code).toBe(0);
  expect(output).toMatch(/Still to do:\n1\. forge\.yml is not valid[\s\S]*max_usd/);
  expect(output).toContain("Forge did not change this file");
  expect(read("forge.yml")).toBe("agent: { max_usd: many }\n");
  expect(read(paths[0] ?? "")).toContain(later);
});
