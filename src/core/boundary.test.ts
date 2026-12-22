import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
let project: string;

// A small copy of the project, so the real one never holds a file that breaks the rule.
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "forge-boundary-"));
  mkdirSync(join(project, "src/core"), { recursive: true });
  mkdirSync(join(project, "src/github"));
  for (const file of ["package.json", "tsconfig.json", "src/core/tsconfig.json"]) {
    cpSync(join(root, file), join(project, file));
  }
  symlinkSync(join(root, "node_modules"), join(project, "node_modules"));
  writeFileSync(join(project, "src/github/client.ts"), "export const client = 1;\n");
  writeFileSync(join(project, "src/core/good.ts"), "export const good = 1;\n");
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function typecheckCore(source: string) {
  writeFileSync(join(project, "src/core/subject.ts"), source);
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  return spawnSync(process.execPath, [tsc, "--noEmit", "-p", "src/core"], {
    cwd: project,
    encoding: "utf8",
  });
}

it("AC4 rejects an import from another src/ folder", () => {
  const result = typecheckCore('export { client } from "../github/client.js";\n');
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain("TS6059");
}, 30_000);

it("AC4 accepts an import from inside src/core/", () => {
  const result = typecheckCore('export { good } from "./good.js";\n');
  expect(result.stdout).toBe("");
  expect(result.status).toBe(0);
}, 30_000);
