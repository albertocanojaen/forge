import { expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { planInit } from "./init.js";
import { findPackages, testsOf } from "./packages.js";

const json = (test?: string) => JSON.stringify(test === undefined ? {} : { scripts: { test } });
const NODE = "tsx --test src/*.test.ts";

/** The packages of these folders, found through the named patterns. */
function find(patterns: string[], folders: string[], pnpm = true) {
  const names = (place: string) =>
    folders.flatMap((folder) => {
      const [name, ...rest] = place ? (folder.split(`${place}/`)[1]?.split("/") ?? []) : [folder];
      return name && rest.length === 0 ? [name] : [];
    });
  const asked: string[] = [];
  const packages = findPackages(
    {
      packageJson: JSON.stringify(pnpm ? {} : { workspaces: { packages: patterns } }),
      pnpmWorkspace: pnpm ? JSON.stringify({ packages: patterns }) : undefined,
    },
    {
      folders: async (place) => names(place),
      text: async (path) => {
        asked.push(path);
        return folders.includes(path.replace("/package.json", "")) ? "{}" : undefined;
      },
    },
  );
  return packages.then((all) => ({ found: all.map(({ folder }) => folder), asked }));
}

it.each([true, false])("AC1 finds the packages of the workspace (pnpm: %s)", async (pnpm) => {
  const folders = ["apps/web", "apps/old", "apps/.hidden", "packages/a", "tools"];
  const patterns = ["./apps/*", "packages/*", "tools/", "gone", "!apps/old"];
  const { found } = await find(patterns, folders, pnpm);
  expect(found).toEqual(["apps/web", "packages/a", "tools"]);
});

it("AC1 never looks outside of the repo, and not at patterns that it does not know", async () => {
  const { found, asked } = await find(["../*", "/etc/*", "a/../b", "**", "x/**/y", "*/z"], ["b"]);
  expect([found, asked]).toEqual([[], []]);
  const nothing = { folders: async () => [], text: async () => "{}" };
  expect(await findPackages({ packageJson: "{", pnpmWorkspace: "a: [" }, nothing)).toEqual([]);
});

it.each([
  [NODE, [{ kind: "node", several: false }]],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a value for the shell.
  ["DB=${DB:-postgres://a:b@c/d} tsx --test src/**/*.spec.ts", [{ kind: "node" }]],
  ["tsc && node --test dist/*.test.js", [{ kind: "node", several: false }]],
  ["node --test a.cjs && tsx --test b.ts", [{ kind: "node", several: true }]],
  ["vitest run", [{ kind: "other", tool: "vitest" }]],
  ["node --test && jest", [{ kind: "other", tool: "jest" }]],
  ["node --test; true", [{ kind: "other" }]],
  ["cd x && node --test", [{ kind: "other" }]],
  ["NODE_OPTIONS=-x node --test", [{ kind: "other" }]],
  ["node --test $(ls)", [{ kind: "other" }]],
  ["mocha", [{ kind: "other", tool: undefined }]],
  ['echo "No tests"', []],
  ['echo "Error: no test specified" && exit 1', []],
  [undefined, []],
])("AC2 knows what the script %j does", (script, expected) => {
  expect(testsOf([{ folder: "a", packageJson: json(script) }])).toMatchObject(expected);
});

const packages = [
  { folder: "apps/api", packageJson: json(NODE) },
  { folder: "apps/web", packageJson: json("vitest run") },
  { folder: "packages/db", packageJson: json("node --test a.cjs && tsx --test b.ts") },
  { folder: "packages/ui", packageJson: json('echo "No tests"') },
];
function plan(test: string, options: { baseBranch?: string; packages?: typeof packages } = {}) {
  const facts = {
    packageJson: JSON.stringify({ packageManager: "pnpm@9.0.0", scripts: { test } }),
    rootFiles: ["pnpm-lock.yaml"],
    packages: options.packages ?? packages,
  };
  const { files, found, todo } = planInit({ facts, commit: "a".repeat(64), story: "", ...options });
  const content = files.find(({ path }) => path === "forge.yml")?.content;
  return { config: parseConfig(content), found: found.join("\n"), todo: todo.join("\n") };
}
const OPTIONS =
  'NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=junit.xml"';

it.each([
  ["CI=1 turbo run test --no-color", " --force --continue --env-mode=loose"],
  ["turbo test --force", " --continue --env-mode=loose"],
  ["pnpm -r test", ""],
])("AC1 writes the command and the file of each package for %j", (script, flags) => {
  const { config, found } = plan(script);
  expect(config.app.test).toBe(`${OPTIONS} pnpm run test${flags}`);
  expect(config.app.junit).toEqual(["apps/api/junit.xml", "packages/db/junit.xml"]);
  expect(found).toContain("Node test runner in 2 packages (apps/api, packages/db)");
});

it("AC2 names the package whose tests do not count, and what to do", () => {
  const { todo } = plan("turbo run test");
  expect(todo).toContain("cannot read the tests of apps/web");
  expect(todo).toContain("--outputFile.junit=junit.xml");
  expect(todo).toContain('"test" of packages/db starts the test runner more than once');
  expect(todo).not.toContain("packages/ui");
});

it.each([
  "turbo run test --filter=web",
  "turbo run test && eslint",
  "turbo run test --affected",
  "turbo run test:unit",
  "npm test --workspaces",
])("AC4 does not guess for the script %j", (script) => {
  expect(plan(script).config.app).toMatchObject({
    test: "pnpm run test",
    junit: "reports/junit.xml",
  });
});

it("AC3 writes the branch where the work happens", () => {
  expect(plan("turbo run test", { baseBranch: "staging" }).config.base_branch).toBe("staging");
  expect(plan("turbo run test").config.base_branch).toBeUndefined();
});
