import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listFiles, readAgentFile } from "./folder.js";

let top: string;
let root: string;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "forge-folder-"));
  root = join(top, "own");
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(top, "secret"), "secret");
  writeFileSync(join(root, "docs/a.md"), "# A");
  writeFileSync(join(root, "forge-plan.yaml"), "stories: []");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
const paths = () => listFiles(root).files.map(({ path }) => path);

it("AC1 of #140 lists the files of all folders, and none when there is no folder", () => {
  expect(paths()).toEqual(["docs/a.md", "forge-plan.yaml"]);
  expect(listFiles(root).cut).toBe(false);
  expect(readAgentFile(root, "docs/a.md").toString()).toBe("# A");
  expect(listFiles(join(top, "none"))).toEqual({ files: [], cut: false });
});

it("AC3 of #140 lists and reads no link, and nothing outside the folder", () => {
  symlinkSync(join(top, "secret"), join(root, "link"));
  symlinkSync(top, join(root, "up"));
  expect(paths()).toEqual(["docs/a.md", "forge-plan.yaml"]);
  for (const path of [
    "link",
    "up/secret",
    "../secret",
    "docs/../../secret",
    "",
    "docs",
    "a\0b",
    "no",
  ]) {
    expect(() => readAgentFile(root, path)).toThrow("Forge cannot show");
  }
  // Also when the folder itself became a link.
  symlinkSync(top, join(top, "all"));
  expect(listFiles(join(top, "all")).files).toEqual([]);
});

it("AC4 of #140 stops after 300 entries, and leaves out what nobody reads", () => {
  mkdirSync(join(root, "node_modules/x"), { recursive: true });
  writeFileSync(join(root, "node_modules/x/index.js"), "");
  expect(paths()).toEqual(["docs/a.md", "forge-plan.yaml"]);
  expect(listFiles(root).cut).toBe(true);
  for (let i = 0; i < 400; i++) writeFileSync(join(root, `${i}.txt`), "");
  const { files, cut } = listFiles(root);
  expect(files.length).toBeLessThanOrEqual(300);
  expect(cut).toBe(true);
});
