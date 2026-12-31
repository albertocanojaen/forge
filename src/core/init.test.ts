import { expect, it } from "vitest";
import { parse } from "yaml";
import { parseConfig } from "./config.js";
import { lineDiff, planInit } from "./init.js";

const commit = "0123456789abcdef".repeat(4);
const vitest = { devDependencies: { vitest: "^5" }, scripts: { test: "vitest run" } };
const vitestFlags =
  '--reporter=default --reporter=junit --outputFile.junit="$PWD/reports/junit.xml"' as const;

function plan(project: object, rootFiles: string[], yarnLock?: string) {
  const facts = { packageJson: JSON.stringify(project), rootFiles, yarnLock };
  const result = planInit({ facts, commit, story: "story" });
  const file = (path: string) => result.files.find((one) => one.path === path)?.content ?? "";
  return { ...result, app: parseConfig(file("forge.yml")).app, file, text: result.todo.join("\n") };
}

it("AC1 plans the workflow with a full commit, forge.yml and the story template", () => {
  const { files, file } = plan(vitest, ["package-lock.json"]);
  expect(files.map(({ path }) => path)).toEqual([
    ".github/workflows/forge.yml",
    "forge.yml",
    ".github/ISSUE_TEMPLATE/story.md",
  ]);
  expect(parse(file(".github/workflows/forge.yml")).jobs.forge.uses).toBe(
    `albertocanojaen/forge/.github/workflows/forge.yml@${commit}`,
  );
});

it.each(["", "main", commit.slice(24), `${commit}-dirty`])("AC1 refuses the commit %j", (wrong) => {
  const facts = { packageJson: "{}", rootFiles: [] };
  expect(() => planInit({ facts, commit: wrong, story: "" })).toThrow("forge init --commit SHA");
});

it.each([
  [undefined, "package-lock.json", "", "npm ci", "npm test --"],
  [undefined, "pnpm-lock.yaml", "", "pnpm install --frozen-lockfile", "pnpm run test"],
  ["pnpm@10.1.0", "yarn.lock", "", "pnpm install --frozen-lockfile", "pnpm run test"],
  [undefined, "yarn.lock", "# yarn lockfile v1", "yarn install --frozen-lockfile", "yarn test"],
  ["yarn@4.1.0+sha224.ab", "yarn.lock", "__metadata:", "yarn install --immutable", "yarn test"],
  ["bun@1.2.3", "bun.lock", "", "npm install --global bun@1.2.3 && bun install", "bun run test"],
])("AC1 packageManager %j with %s", (packageManager, lock, yarnLock, install, test) => {
  const { app } = plan({ ...vitest, packageManager }, [lock], yarnLock);
  expect(app.install).toContain(install);
  expect(app.test).toBe(`${test} ${vitestFlags}`);
  expect(app.junit).toBe("reports/junit.xml");
});

it("AC1 does not guess between two lock files or run an unknown package manager", () => {
  expect(() => plan({}, ["yarn.lock", "bun.lock"])).toThrow("lock files of yarn and bun");
  expect(() => plan({ packageManager: "bun@1; id" }, [])).toThrow("Change it and run again");
  expect(plan(vitest, []).text).toContain("Commit the lock file of npm (package-lock.json)");
  expect(plan(vitest, ["pnpm-lock.yaml"]).text).toContain('Set "packageManager"');
});

it("AC1 uses Playwright without a script and installs its browsers", () => {
  const { app } = plan({ devDependencies: { "@playwright/test": "1" } }, ["pnpm-lock.yaml"]);
  expect(app.install).toMatch(/ && pnpm exec playwright install --with-deps$/);
  expect(app.test).toBe(
    "PLAYWRIGHT_JUNIT_OUTPUT_FILE=reports/junit.xml pnpm exec playwright test --reporter=list,junit",
  );
});

it("AC1 says which package Jest needs", () => {
  const project = { devDependencies: { jest: "30" }, scripts: { test: "tsc && CI=1 jest" } };
  const { app, text } = plan(project, ["package-lock.json"]);
  expect(app.test).toBe(
    "JEST_JUNIT_OUTPUT_FILE=reports/junit.xml npm test -- --reporters=default --reporters=jest-junit",
  );
  expect(text).toContain("npm install --save-dev jest-junit");
  const ready = { ...project, dependencies: { "jest-junit": "16" } };
  expect(plan(ready, ["package-lock.json"]).text).not.toContain("jest-junit");
});

it.each([
  "vitest run && eslint .",
  "vitest run && playwright test",
  "vitest --watch",
  "vitest -w",
  "vitest run | tee log",
  "npm run test:unit",
])("AC1 does not guess the JUnit flags for the script %j", (test) => {
  const { app, text } = plan({ ...vitest, scripts: { test } }, ["package-lock.json"]);
  expect(app.test).toBe("npm test");
  expect(text).toContain('Make "npm test" write a JUnit file to reports/junit.xml');
  expect(text).toContain(`Vitest: ${vitestFlags}`);
});

const nodeOptions = (file: string) =>
  `NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=${file}"`;

it.each(["node --test", "tsc && tsx --test src/*.test.ts", "CI=1 node --import tsx --test"])(
  "AC5 sets the JUnit output of the Node test runner for %j",
  (test) => {
    const { app } = plan({ scripts: { test } }, ["pnpm-lock.yaml"]);
    expect(app.test).toBe(`mkdir -p reports && ${nodeOptions("reports/junit.xml")} pnpm run test`);
    expect(app.junit).toBe("reports/junit.xml");
  },
);

it.each([
  "node run.js --test",
  "node --test --test-reporter=dot",
  "NODE_OPTIONS=--no-warnings node --test",
  "node --test a && node --test b",
  "node --test && vitest run",
  "cd sub && node --test",
])("AC5 does not guess for the script %j", (test) => {
  expect(plan({ scripts: { test } }, ["package-lock.json"]).app.test).toBe("npm test");
});

it("AC5 says exactly what to add when Turbo runs the tests", () => {
  const { app, text } = plan({ scripts: { test: "turbo run test" } }, ["pnpm-lock.yaml"]);
  expect(app.test).toBe("pnpm run test");
  const added = /under "app" in forge.yml.*:\n([\s\S]*?)\n {3}Listing/.exec(text)?.[1] ?? "";
  expect(parseConfig(`app:\n${added}`).app).toMatchObject({
    test: `${nodeOptions("junit.xml")} pnpm run test --force --continue --env-mode=loose`,
    junit: ["apps/web/junit.xml", "packages/core/junit.xml"],
  });
  const other = plan({ scripts: { test: "npm test --workspaces" } }, []).text;
  expect(other).toContain("with Turbo, also add --force --continue");
});

it.each([
  ["turbo run test --force", "--continue --env-mode=loose"],
  ["turbo run test --continue=always --env-mode strict", "--force"],
  ["turbo run test --force --continue --env-mode=loose", ""],
])("AC5 gives Turbo no flag twice for %j", (test, added) => {
  const { text } = plan({ scripts: { test } }, ["package-lock.json"]);
  expect(text).toContain(`junit.xml" npm test${added && ` -- ${added}`}\n`);
});

it("AC5 says how no report gets lost when several packages run tests", () => {
  const { text } = plan({ scripts: { test: "turbo run test" } }, ["pnpm-lock.yaml"]);
  expect(text).toContain("only one test command in each package");
  expect(text).toMatch(
    /Listing the path of each package that has tests is the safest.*A pattern such as/,
  );
});

it("AC1 says that there are no tests, or that a second tool does not count", () => {
  const scripts = { test: 'echo "Error: no test specified" && exit 1' };
  expect(plan({ scripts }, []).text).toContain("Add tests and a script");
  const both = { ...vitest, dependencies: { "@playwright/test": "1" } };
  expect(plan(both, []).text).toContain("Only the results of Vitest count");
});

it("AC2 shows old, new and equal lines, and no control characters", () => {
  expect(lineDiff("a\nb\u001b[2J\nc\n", "a\nx\nc\nd\n")).toBe(" a\n-b\uFFFD[2J\n+x\n c\n+d\n ");
});

it("AC3 lists the settings, the secret, the labels and the warnings", () => {
  const { text } = plan(vitest, ["package-lock.json"]);
  for (const part of [
    "Allow GitHub Actions to create and approve pull requests",
    "ANTHROPIC_API_KEY",
    "COPILOT_GITHUB_TOKEN",
    "forge:ready",
    "forge:blocked",
    "trust everyone who can edit issues",
    "GitHub Free has no draft pull requests",
    "Node 24",
  ]) {
    expect(text).toContain(part);
  }
});

it("AC1 AC2 of #289 names the lint, type check and build that the repo has", () => {
  const scripts = { build: "vite build", lint: "oxlint", typecheck: "tsc --watch", dev: "vite" };
  const { app, text } = plan({ ...vitest, scripts }, ["pnpm-lock.yaml"]);
  expect(app.checks).toEqual(["pnpm run lint", "pnpm run build"]);
  expect(text).toContain("Try these once: pnpm run lint, pnpm run build.");
  const none = plan(vitest, ["package-lock.json"]);
  expect(none.file("forge.yml")).not.toContain("checks");
  expect(none.text).not.toContain("Try these once");
});

it("AC4 of #424 takes the formatter of the project, and names the line for an old forge.yml", () => {
  const scripts = { format: "biome check --write" };
  const fresh = plan({ ...vitest, scripts }, ["pnpm-lock.yaml"]);
  expect(fresh.app.format).toBe("pnpm run format");
  expect(fresh.text).not.toContain("Add this line");
  const looks = plan({ ...vitest, scripts: { format: "prettier --check ." } }, ["pnpm-lock.yaml"]);
  expect(looks.app.format).toBeUndefined();

  const old = (config: string) =>
    planInit({
      facts: {
        packageJson: JSON.stringify({ ...vitest, scripts }),
        rootFiles: ["pnpm-lock.yaml"],
        config,
      },
      ...{ commit, story: "story" },
    }).todo.join("\n");
  expect(old("app: { test: pnpm test }\n")).toContain('"format: pnpm run format"');
  expect(old("app: { format: pnpm run format }\n")).not.toContain("Add this line");
});
