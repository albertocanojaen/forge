import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { criteriaIn } from "./core/criteria.js";
import { commandsOf, type Run, runProgram, scaffold } from "./scaffold.js";

let parent: string;
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), "forge-scaffold-"));
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

const own = { commit: "c".repeat(64), story: "story\n" };
const junit = (inside: string) =>
  `<testsuites><testsuite name="a"><testcase name="counts">${inside}</testcase></testsuite></testsuites>`;

/** Does what the programs would do to the files. */
function fakes(report: string | undefined) {
  const calls: string[][] = [];
  const run: Run = async (program, args, folder) => {
    calls.push([program, ...args]);
    if (args[0] === "exec") {
      mkdirSync(join(folder, "shop/src"), { recursive: true });
      writeFileSync(join(folder, "shop/package.json"), '{ "name": "shop" }');
      writeFileSync(join(folder, "shop/.gitignore"), "node_modules\n");
    }
    if (args[0] === "install") writeFileSync(join(folder, "package-lock.json"), "{}");
    if (args[0] === "pkg") {
      const text = '{ "scripts": { "test": "vitest run" }, "devDependencies": { "vitest": "5" } }';
      writeFileSync(join(folder, "package.json"), text);
    }
    if (program === "sh" && report) {
      mkdirSync(join(folder, "reports"));
      writeFileSync(join(folder, "reports/junit.xml"), report);
    }
  };
  return { calls, run };
}

it("AC3 of #115 makes the app at fixed versions, with a test and the files of Forge", async () => {
  const { calls, run } = fakes(junit(""));
  mkdirSync(join(parent, "shop"));
  writeFileSync(join(parent, "shop/old"), "");
  const steps: string[] = [];
  const onStep = (step: string) => steps.push(step);
  const folder = await scaffold({ parent, name: "shop", layout: "spa", own, run, onStep });
  const read = (path: string) => readFileSync(join(folder, path), "utf8");
  expect(() => read("old")).toThrow("ENOENT");
  expect(steps).toHaveLength(3);
  const packages = [...(calls[0] ?? []), ...(calls[1] ?? [])].filter((arg) => /.@/.test(arg));
  expect(packages).toHaveLength(5);
  for (const name of packages) expect(name).toMatch(/.@\d+\.\d+\.\d+$/);
  const shown = commandsOf("spa", "shop");
  expect(calls.slice(0, 2).map((call) => call.join(" "))).toEqual(shown.slice(0, 2));
  expect(calls.at(-1)?.join(" ")).toBe(shown.at(-1));
  expect(read("forge.yml")).toContain("install: npm ci");
  expect(read(".github/workflows/forge.yml")).toContain(own.commit);
  expect(read(".github/ISSUE_TEMPLATE/story.md")).toBe("story\n");
  expect(read(".gitignore")).toContain("reports");
  // It must not be proof for the first criterion of a story.
  expect(criteriaIn(read("src/App.test.tsx"))).toEqual([]);
});

it("AC6 of #115 puts no name in the only command that goes through a shell", async () => {
  const { calls, run } = fakes(junit(""));
  await scaffold({ parent, name: "shop", layout: "spa", own, run });
  const shells = calls.filter(([program]) => program === "sh");
  expect(shells).toEqual([
    [
      "sh",
      "-c",
      'npm test -- --reporter=default --reporter=junit --outputFile.junit="$PWD/reports/junit.xml"',
    ],
  ]);
});

it.each([
  ["no report", undefined],
  ["a failed test", junit("<failure/>")],
])("AC3 of #115 refuses an app with %s", async (_, report) => {
  const { run } = fakes(report);
  await expect(scaffold({ parent, name: "shop", layout: "spa", own, run })).rejects.toThrow(
    "no passing test",
  );
});

it("AC5 of #115 says which program failed, and why", async () => {
  const run: Run = (_, __, folder) => runProgram("sh", ["-c", "echo broken >&2; exit 3"], folder);
  await expect(scaffold({ parent, name: "shop", layout: "spa", own, run })).rejects.toThrow(
    /failed: broken/,
  );
});
