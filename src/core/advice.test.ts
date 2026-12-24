import { expect, it } from "vitest";
import { allowsNode, missingJunit } from "./advice.js";
import { parseConfig } from "./config.js";

it.each([
  [">=24", true],
  [">= 20 <25", true],
  ["^22 || ^24.1.0", true],
  ["24.x", true],
  ["*", true],
  [">22", true],
  ["<24.5", true],
  ["<24.0.0", false],
  [">24", false],
  ["^22.1.0", false],
  ["20.x || 22.x", false],
  ["20 - 26", undefined],
  ["lts/*", undefined],
])("says if the range %s accepts Node 24", (range, answer) => {
  expect(allowsNode(range)).toBe(answer);
});

const packageOf = (folder: string, test: string) => ({
  folder,
  packageJson: JSON.stringify({ scripts: { test } }),
});
const packages = [
  packageOf("apps/api", "node --test"),
  packageOf("apps/web", "tsx --test src/a.test.ts"),
  packageOf("apps/docs", "vitest run"),
  packageOf("apps/none", "echo no"),
];
const NODE = 'NODE_OPTIONS="--test-reporter=junit --test-reporter-destination=junit.xml" pnpm test';
const appOf = (junit: string[], test = NODE) =>
  parseConfig(JSON.stringify({ app: { test, junit } })).app;

it("finds the packages whose tests prove nothing, because app.junit does not name them", () => {
  expect(missingJunit(appOf(["apps/api/junit.xml"]), packages)).toEqual(["apps/web/junit.xml"]);
  for (const all of ["apps/*/junit.xml", "./apps/{api,web}/junit.xml"]) {
    expect(missingJunit(appOf([all]), packages)).toEqual([]);
  }
  // Nobody knows where another command writes.
  expect(missingJunit(appOf(["reports/junit.xml"], "pnpm test"), packages)).toEqual([]);
});
