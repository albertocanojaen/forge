import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { verifyJob } from "./verify-job.js";

let root: string;
const at = (...path: string[]) => join(root, ...path);
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: at("checkout"),
    encoding: "utf8",
  }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-verify-test-"));
  mkdirSync(at("checkout"));
  mkdirSync(at("base"));
  git("init", "--quiet");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const xml = (inside = "") => `<testsuite><testcase name="AC1 x">${inside}</testcase></testsuite>`;
const good = { passed: 1, failed: 0, skipped: 0 };

/** Runs the job with these commands in the base commit's config, and gives what it leaves. */
async function verify(app: Record<string, string>, environment: NodeJS.ProcessEnv = {}) {
  write("base/forge.yml", JSON.stringify({ app: { install: "true", junit: "out/j.xml", ...app } }));
  write("checkout/good.xml", xml());
  write("checkout/bad.xml", xml("<failure/>"));
  git("add", "--all");
  git("commit", "--quiet", "--message", "work");
  const lines: string[] = [];
  const code = await verifyJob({
    environment: {
      PATH: process.env.PATH,
      FORGE_BASE: at("base"),
      FORGE_CHECKOUT: at("checkout"),
      FORGE_COMMIT: git("rev-parse", "HEAD"),
      ...environment,
    },
    folder: root,
    log: (line) => lines.push(line),
    limits: { installMs: 5_000, testMs: 1_500 },
  });
  const file = at("test-results.json");
  const results: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  return { code, results, log: lines.join("\n") };
}
const save = (file: string) => `mkdir -p out && cp ${file} out/j.xml`;

it("AC1 runs the commands of the base commit on the branch, without the files that steer the job", async () => {
  write("checkout/forge.yml", '{ "app": { "install": "touch wrong", "test": "touch wrong" } }');
  const app = {
    install: "cp good.xml installed",
    test: "env > env.txt; mkdir out; cp installed out/j.xml",
  };
  const result = await verify(app, { GITHUB_ENV: "/x", ACTIONS_RUNTIME_TOKEN: "y", CI: "true" });
  expect(result).toMatchObject({ code: 0, results: { report: good } });
  expect(existsSync(at("checkout/wrong"))).toBe(false);
  const seen = readFileSync(at("checkout/env.txt"), "utf8");
  expect(seen).toContain("CI=true");
  expect(seen).not.toMatch(/^(GITHUB_|ACTIONS_|FORGE_)/m);
  expect(result.log).toMatch(/::stop-commands::([\w-]+)\n[\s\S]*\n::\1::/);
});

it("AC1 refuses another commit than the one that Forge pushed", async () => {
  const result = await verify({ test: save("good.xml") }, { FORGE_COMMIT: "0".repeat(40) });
  expect(result).toMatchObject({ code: 1, results: undefined });
  expect(result.log).toContain("not the commit that Forge pushed");
});

it.each(["GITHUB_TOKEN", "GH_TOKEN", "ANTHROPIC_API_KEY"])(
  "AC1 stops when %s is set",
  async (name) => {
    const result = await verify({ test: save("good.xml") }, { [name]: "secret-value" });
    expect(result).toMatchObject({ code: 1, results: undefined });
    expect(result.log).toContain(`${name} is set`);
    expect(result.log).not.toContain("secret-value");
  },
);

it("AC3 ends well with the report when tests fail", async () => {
  const result = await verify({ test: `${save("bad.xml")}; exit 1` });
  expect(result).toMatchObject({ code: 0, results: { report: { passed: 0, failed: 1 } } });
});

it.each([
  ["install fails", { install: "exit 3", test: save("good.xml") }, "install_failed"],
  ["there is no file", { test: "true" }, "no_junit"],
  ["the file is broken", { test: "mkdir out; echo '<testsuite>' > out/j.xml" }, "bad_junit"],
  ["the file is a link", { test: "mkdir out; ln -s ../good.xml out/j.xml" }, "bad_junit"],
  ["the file is outside", { test: "true", junit: "../base/forge.yml" }, "bad_junit"],
  [
    "the command fails after good tests",
    { test: `${save("good.xml")}; exit 1` },
    "tests_incomplete",
  ],
  [
    "the command hangs after good tests",
    { test: `${save("good.xml")}; sleep 60` },
    "tests_incomplete",
  ],
  ["only an old file is there", { test: "true", junit: "good.xml" }, "no_junit"],
])("AC4 ends well without a report when %s", async (_name, app, problem) => {
  expect(await verify(app)).toMatchObject({ code: 0, results: { problem } });
});

it("AC4 stops what the tests leave behind, and writes the results through no link", async () => {
  write("other.txt", "keep");
  const later = `(sleep 1; ${save("bad.xml")}; touch late) &`;
  const link = `ln -s "${at("other.txt")}" "${at("test-results.json")}"`;
  const result = await verify({ test: `${later} ${link}; ${save("good.xml")}` });
  expect(result).toMatchObject({ code: 0, results: { report: good } });
  expect(readFileSync(at("other.txt"), "utf8")).toBe("keep");
  await new Promise((resolve) => setTimeout(resolve, 1_300));
  expect(existsSync(at("checkout/late"))).toBe(false);
});
