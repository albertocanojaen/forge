import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const tsc = join(root, "node_modules/typescript/bin/tsc");
const commands = ["gate", "implement", "publish", "verify", "report"];

describe("the built CLI", () => {
  let outDir: string;

  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), "forge-build-"));
    writeFileSync(join(outDir, "package.json"), '{ "type": "module" }');
    execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", outDir], {
      cwd: root,
    });
  }, 60_000);

  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(outDir, "cli.js"), ...args], { encoding: "utf8" });

  it("AC2 lists every command with --help", () => {
    const result = run("--help");
    expect(result.status).toBe(0);
    const listed = [...result.stdout.matchAll(/^ {2}([a-z]+) /gm)].map((match) => match[1]);
    expect(listed).toEqual(commands);
  });

  it.each(commands)("AC2 %s exits with code 2 and says it is not implemented yet", (command) => {
    const result = run(command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("not implemented yet");
  });

  it.each([[[]], [["toString"]]])("exits with code 2 and points to the help for %j", (args) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Usage: forge|forge --help/);
  });
});
