import { execFileSync } from "node:child_process";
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
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { matchCriteria } from "../core/criteria.js";
import { screenshotsSchema } from "../core/screenshots.js";
import { testResultsSchema } from "../core/test-report.js";
import { toolsHere, verifyJob } from "./verify-job.js";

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
afterEach(() => {
  // Some tests leave folders that cannot be emptied.
  execFileSync("chmod", ["-R", "u+rwX", root]);
  rmSync(root, { recursive: true, force: true });
});

const xml = (inside = "") => `<testsuite><testcase name="AC1 x">${inside}</testcase></testsuite>`;
const good = { passed: 1, failed: 0, skipped: 0 };

/** Runs the job with these commands in the base commit's config, and gives what it leaves. */
async function verify(app: Record<string, string | string[]>, environment: NodeJS.ProcessEnv = {}) {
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
  const list = at("screenshots.json");
  const screenshots = existsSync(list)
    ? screenshotsSchema.parse(JSON.parse(readFileSync(list, "utf8")))
    : undefined;
  return { code, results, screenshots, log: lines.join("\n") };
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

it.each(["GITHUB_TOKEN", "GH_TOKEN", "ANTHROPIC_API_KEY", "COPILOT_GITHUB_TOKEN"])(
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

const CRASH = "echo '# Fatal error in , line 0'; echo '# Check failed: jit_page.has_value().'";

it("runs the tests once more when Node itself crashed, and counts only the second time", async () => {
  // The crash also makes a test fail in the first file, as the test runner of Node does.
  const test = `[ -e again ] && { ${save("good.xml")}; exit 0; }; touch again; ${save("bad.xml")}; ${CRASH}; exit 1`;
  const result = await verify({ test });
  expect(result).toMatchObject({ code: 0, results: { report: good } });
  expect(result.log).toContain("They run once more");
});

it("names no failed test after two crashes, so that no agent works on it, and does not try again", async () => {
  const test = `echo x >> count; ${save("bad.xml")}; ${CRASH} >&2; exit 1`;
  expect(await verify({ test })).toMatchObject({ code: 0, results: { problem: "crashed" } });
  expect(readFileSync(at("checkout/count"), "utf8")).toBe("x\nx\n");
});

it("shows a test that fails after a crash, and runs nothing again without one", async () => {
  const later = `[ -e again ] || { touch again; ${CRASH}; exit 1; }; ${save("bad.xml")}; exit 1`;
  expect((await verify({ test: later })).results).toMatchObject({ report: { failed: 1 } });
  const fails = `echo x >> count; ${save("bad.xml")}; exit 1`;
  expect((await verify({ test: fails })).results).toMatchObject({ report: { failed: 1 } });
  expect(readFileSync(at("checkout/count"), "utf8")).toBe("x\n");
});

it("does not wait for a process that left the group and keeps the output open", async () => {
  const start = Date.now();
  const result = await verify({ test: `setsid sleep 8 & ${save("good.xml")}` });
  expect(result.results).toEqual({ report: expect.objectContaining(good) });
  expect(Date.now() - start).toBeLessThan(6_000);
});

const PACKAGES = { junit: "{apps,packages}/*/j.xml" };
const both = "cp good.xml packages/a/j.xml; cp bad.xml apps/b/j.xml";

it.each([
  ["all files count", `${both}; exit 1`, { report: { passed: 1, failed: 1, skipped: 0 } }],
  ["one is broken", `${both}; echo '<testsuite>' > apps/b/j.xml`, { problem: "bad_junit" }],
  ["only old files are there", "true", { problem: "no_junit" }],
  [
    "an old file comes back with its folder",
    "cp good.xml packages/a/j.xml; mv old apps/c",
    { problem: "bad_junit" },
  ],
])("#83 AC1 AC2 AC3 with several packages: %s", async (_name, test, results) => {
  for (const path of ["packages/a", "apps/b", "old"]) write(`checkout/${path}/j.xml`, xml());
  expect(await verify({ ...PACKAGES, test })).toMatchObject({ code: 0, results });
});

it("AC2 is incomplete when the tests fail and a package left no report, and names it safely", async () => {
  for (const name of ["a", "b", "c", "\n::error::##[x"]) write(`checkout/packages/${name}/x`, "");
  const junit = "packages/*/j.xml";
  // The tests of c are for the same criterion as those of a, and stop before they write a file.
  const test = "cp good.xml packages/a/j.xml; cp bad.xml packages/b/j.xml";
  const failed = await verify({ junit, test: `${test}; exit 1` });
  expect(failed.results).toEqual({ problem: "tests_incomplete" });
  expect(failed.log).toContain('"packages/c/j.xml"');
  expect(failed.log).toContain('"packages/\\n::error::#\\u0023[x/j.xml"');
  expect(failed.log).not.toMatch(/"packages\/[ab]\//);
  // A package can have no tests.
  expect(await verify({ junit, test })).toMatchObject({ results: { report: { passed: 1 } } });
});

const some = "cp good.xml packages/a/j.xml; cp bad.xml packages/ab/j.xml";
it.each([
  [
    "another report of the package is there",
    ["packages/*/j.xml", "packages/*/e2e.xml"],
    `${some}; for p in a ab; do cp good.xml packages/$p/e2e.xml; done; cp good.xml packages/c/j.xml`,
    '"packages/c/e2e.xml"',
  ],
  [
    "the same with braces",
    "packages/*/{j,e2e}.xml",
    `${some}; for p in a ab; do cp good.xml packages/$p/e2e.xml; done; cp good.xml packages/c/j.xml`,
    '"packages/c/e2e.xml"',
  ],
  [
    "the name of another package starts the same",
    "packages/{a,ab,c}*/j.xml",
    "cp bad.xml packages/ab/j.xml; cp good.xml packages/c/j.xml",
    '"packages/a/j.xml"',
  ],
  ["the file name has a *", "r/*.xml", "cp good.xml r/a.xml; cp bad.xml r/b.xml", '"r/*.xml"'],
  [
    "a folder in the middle is not there",
    "packages/*/e*/j.xml",
    "cp good.xml packages/a/e/j.xml; cp bad.xml packages/ab/e/j.xml",
    '"packages/c/e*/j.xml"',
  ],
  [
    "the tests make the folders",
    "out/*/j.xml",
    "mkdir -p out/a out/b; cp good.xml out/a/j.xml; cp bad.xml out/b/j.xml",
    '"out/a/j.xml"',
  ],
  [
    "the tests remove a folder",
    "packages/*/j.xml",
    `${some}; rm -r packages/c`,
    '"packages/c/j.xml"',
  ],
  [
    "the tests remove a folder that had no place for a report",
    "packages/*/e*/j.xml",
    "for p in a ab; do cp good.xml packages/$p/e/j.xml; done; cp bad.xml packages/a/e/j.xml; rm -r packages/c",
    '"packages/c/e*/j.xml"',
  ],
  [
    "a package becomes a file",
    "packages/*/j.xml",
    `${some}; rm -r packages/c; touch packages/c`,
    '"packages/c/j.xml"',
  ],
  [
    "a package is a link that leads nowhere",
    "{packages,links}/*/j.xml",
    `${some}; cp good.xml packages/c/j.xml`,
    '"links/x/j.xml"',
  ],
  [
    "one pattern finds nothing",
    "{packages,apps}/*/j.xml",
    `${some}; cp good.xml packages/c/j.xml`,
    '"apps/*/j.xml"',
  ],
])("AC2 proves nothing after a failure when %s", async (_name, junit, test, named) => {
  for (const path of ["packages/a/e", "packages/ab/e", "packages/c", "r"]) {
    write(`checkout/${path}/x`, "");
  }
  mkdirSync(at("checkout/links"));
  symlinkSync("nowhere", at("checkout/links/x"));
  const { results, log } = await verify({ junit, test: `${test}; exit 1` });
  expect(results).toEqual({ problem: "tests_incomplete" });
  expect(log.split("The command ended").at(-1)).toContain(named);
});

it("AC1 reads a * in the file name when the command goes well", async () => {
  const test = "mkdir r; cp good.xml r/a.xml; cp good.xml r/b.xml";
  const { results } = await verify({ junit: "r/*.xml", test });
  expect(results).toMatchObject({ report: { passed: 2 } });
});

it.each(["true", "exit 1"])("AC2 needs every listed file, also after %j", async (end) => {
  write("checkout/packages/a/x", "");
  const test = `cp good.xml packages/a/j.xml; cp bad.xml bad/j.xml; ${end}`;
  write("checkout/bad/x", "");
  const junit = ["packages/a/j.xml", "{bad,packages/zzz}/j.xml"];
  const result = await verify({ junit, test });
  expect(result.results).toEqual({ problem: "no_junit" });
  expect(result.log).toContain('"packages/zzz/j.xml"');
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

const PNG = "\\x89PNG\\r\\n\\x1a\\n\\0\\0\\0\\rIHDR";
const shot = (name: string) => `mkdir -p shots && printf '${PNG}' > shots/${name}`;

it("AC1 collects the screenshots of the run, which belong to a criterion by name", async () => {
  write("checkout/forge.yml", '{ "app": { "screenshots": "wrong/" } }');
  write("checkout/shots/AC1-old.png", "\x89PNG");
  const app = {
    install: shot("AC1-install.png"),
    test: `${save("bad.xml")}; ${shot("AC1-cart.png")}; ${shot("AC10.png")}; exit 1`,
    screenshots: "shots/",
  };
  const { code, results, screenshots } = await verify(app);
  expect(code).toBe(0);
  expect(screenshots).toEqual({
    saved: ["AC1-cart.png", "AC10.png"],
    skipped: [
      { file: "AC1-install.png", reason: "old" },
      { file: "AC1-old.png", reason: "old" },
    ],
    complete: true,
  });
  expect(existsSync(at("screenshots/AC1-cart.png"))).toBe(true);
  const criteria = [{ id: "AC1", text: "x" }];
  const [matched] = matchCriteria(criteria, results as never, screenshots?.saved ?? []);
  expect(matched?.screenshots).toEqual(["AC1-cart.png"]);
});

it.each([
  ["the tests make none", { test: save("good.xml") }],
  ["the folder is empty", { test: `mkdir evidence; ${save("good.xml")}` }],
  ["install fails", { install: "exit 1" }],
])("AC2 ends well and says that there are none when %s", async (_name, app) => {
  const result = await verify(app);
  expect(result.code).toBe(0);
  expect(result.screenshots).toEqual({ saved: [], skipped: [], complete: true });
  expect(result.log).toContain("Screenshots: none.");
  expect(existsSync(at("screenshots"))).toBe(false);
});

it("AC3 names a skipped file in the data and safely in the log", async () => {
  const test = "mkdir evidence; echo x > $'evidence/a\\n::error::b.png'";
  const { code, screenshots, log } = await verify({ test });
  expect(code).toBe(0);
  expect(screenshots?.skipped).toEqual([{ file: "a\n::error::b.png", reason: "bad_name" }]);
  expect(log).toContain('Skipped "a\\n::error::b.png": Its name');
  expect(log).not.toMatch(/^::error/m);
});

it("AC3 prints no name that the runner reads as a command in the old form", async () => {
  const { screenshots, log } = await verify({
    test: "mkdir evidence; echo > 'evidence/##[error]a.png'",
  });
  expect(screenshots?.skipped).toEqual([{ file: "##[error]a.png", reason: "not_image" }]);
  expect(log).toContain('Skipped "#\\u0023[error]a.png"');
  // The command itself comes from the base commit.
  expect(log.replace(/^Running: .*/gm, "")).not.toContain("##[");
});

it.each(["screenshots", "screenshots.json", "test-results.json"])(
  "AC2 keeps the results when the tests leave a folder %s that cannot be removed",
  async (name) => {
    const plant = `mkdir -p ../${name}/d; touch ../${name}/d/x.png; chmod 500 ../${name}/d`;
    const test = `${save("good.xml")}; ${shot("AC1.png")}; ${plant}`;
    const result = await verify({ test, screenshots: "shots" });
    expect(result).toMatchObject({ code: 0, results: { report: good } });
    expect(result.screenshots).toEqual({ saved: ["AC1.png"], skipped: [], complete: true });
    // Nothing that was planted gets into the upload.
    expect(readdirSync(at("screenshots"))).toEqual(["AC1.png"]);
  },
);

it("AC2 records an incomplete list when the screenshots cannot be collected at all", async () => {
  const result = await verify({ test: 'rm -rf "$PWD"' });
  expect(result).toMatchObject({ code: 0, results: { problem: "bad_junit" } });
  const skipped = [{ file: "evidence/", reason: "unreadable" }];
  expect(result.screenshots).toEqual({ saved: [], skipped, complete: false });
  expect(result.log).toContain("The screenshots cannot be collected");
});

it("AC2 of #232 hides values of this job in the message of a failed test", async () => {
  write("checkout/secret.xml", xml('<failure message="got top-secret-1 ::x"/>'));
  const result = await verify(
    { test: `${save("secret.xml")}; exit 1` },
    { NPM_TOKEN: "top-secret-1" },
  );
  expect(result.results).toMatchObject({ report: { tests: [{ message: "got [NPM_TOKEN] ::x" }] } });
  expect(JSON.stringify(result)).not.toContain("top-secret-1");
});

it("AC3 of #232 keeps the results without the messages when they are too large together", async () => {
  const failure = `<testcase name="t"><failure>${"x".repeat(1_000)}</failure></testcase>`;
  write("checkout/large.xml", `<testsuite>${failure.repeat(6_000)}</testsuite>`);
  const { results } = await verify({ test: `${save("large.xml")}; exit 1` });
  expect(results).toMatchObject({ report: { failed: 6_000 } });
  expect(JSON.stringify(results)).not.toContain("message");
});

it("AC1 AC2 of #288 runs the checks after the tests, and keeps what one that fails said", async () => {
  const bad = `for i in $(seq 900); do echo line-$i; done; echo "no types" >&2; exit 2`;
  const { code, results, log } = await verify({
    test: `${save("good.xml")}; touch tested`,
    checks: ["test -f tested", bad, "true"],
  });
  expect(code).toBe(0);
  const { checks, ...tests } = testResultsSchema.parse(results);
  expect(tests).toMatchObject({ report: good });
  expect(checks?.map(({ status }) => status)).toEqual(["passed", "failed", "passed"]);
  const [, failed] = checks ?? [];
  expect(failed?.message?.length).toBeLessThanOrEqual(6_010);
  expect(failed?.message).toMatch(/^…\nline-1\n[\s\S]*\n…\n[\s\S]*line-900\nno types$/);
  expect(log).toContain('Check "true": passed.');
});

it("AC1 of #288 calls a check unfinished when the time is over or Node crashes twice", async () => {
  const crash = 'printf "# Fatal error in x\\n# Check failed: y\\n" >&2; echo x >> tries; exit 133';
  const { results } = await verify({
    test: save("good.xml"),
    checks: [crash, "sleep 9", "touch late"],
  });
  const status = "unfinished";
  expect(results).toMatchObject({
    checks: [{ status }, { command: "sleep 9", status }, { command: "touch late", status }],
  });
  expect(readFileSync(at("checkout/tries"), "utf8")).toBe("x\nx\n");
  expect(existsSync(at("checkout/late"))).toBe(false);
});

it("AC3 of #288 passes on no secret and no command for the runner from a check", async () => {
  const result = await verify(
    { test: save("good.xml"), checks: ['echo "::error::$NPM_TOKEN ##[x]"; exit 1'] },
    { NPM_TOKEN: "top-secret-1" },
  );
  expect(result.results).toMatchObject({
    checks: [{ message: ": :error::[NPM_TOKEN] # #[x]" }],
  });
  expect(JSON.stringify(result)).not.toContain("top-secret-1");
});

it("AC6 of #288 leaves the same results without checks, and runs none after a failed install", async () => {
  const none = await verify({ test: save("good.xml") });
  expect(none.results).not.toHaveProperty("checks");
  const { results } = await verify({ install: "false", test: "true", checks: ["true"] });
  expect(results).toEqual({ problem: "install_failed" });
});

it("AC2 of #251 says which tools the commit runs with, and unknown when it cannot", () => {
  write("base/package-lock.json", "{}");
  const read = () => toolsHere(at("base"), { PATH: process.env.PATH });
  expect(read()).toEqual({ node: process.versions.node, manager: null, fingerprint: null });
  write("base/package.json", "{}");
  expect(read().manager).toMatch(/^npm@\d+\.\d+\.\d+/);
  write("base/package.json", '{ "packageManager": "npm" }');
  expect(read().manager).toBeNull();
});

it("AC1 AC2 AC3 of #337 counts no test from before the story as proof, but still its failure", async () => {
  const old = 'test("AC1 old", f);\ntest("AC2 old", f);\n';
  write("base/a.test.js", old);
  write("checkout/moved.test.js", `${old}test("AC2 new", f);\n`);
  const names = [["AC1 old"], ["AC2 old", "<failure/>"], ["AC2 new"]];
  const cases = names.map(
    ([name, inside = ""]) => `<testcase name="${name?.replace("AC", "AC#")}">${inside}</testcase>`,
  );
  write("checkout/all.xml", `<testsuite>${cases.join("")}</testsuite>`);
  // The "#" keeps the names out of the code. What the tests change comes too late.
  const test = `rm moved.test.js; echo 'test("AC1 old", f)' > b.test.js; mkdir -p out; sed 's/AC#/AC/g' all.xml > out/j.xml; exit 1`;
  const { results } = await verify({ test });
  const parsed = testResultsSchema.parse(results);
  expect(parsed).toMatchObject({ report: { passed: 2, failed: 1 } });
  const criteria = ["AC1", "AC2"].map((id) => ({ id, text: id }));
  expect(matchCriteria(criteria, parsed, [])).toMatchObject([
    { status: "no_proof", tests: [] },
    { status: "proven", tests: ["AC2 new"] },
  ]);
});

it("keeps the end of the output when the tests fail and their file cannot be read", async () => {
  const broken = "mkdir -p out; echo '<testsuite>' > out/j.xml; echo no table";
  const failed = await verify({ test: `${broken}; exit 1` });
  expect(failed.results).toEqual({ problem: "bad_junit", message: "no table" });
  const passed = await verify({ test: broken });
  expect(passed.results).toEqual({ problem: "bad_junit" });
});

it("AC3 AC4 of #361 names the new packages, and says why they cannot be installed", async () => {
  const isolated = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
  write("base/package.json", '{ "dependencies": { "zod": "4.0.0" } }');
  execFileSync("git", ["init", "--quiet"], { cwd: at("base"), env: isolated });
  execFileSync("git", ["add", "--all"], { cwd: at("base"), env: isolated });
  write("checkout/package.json", '{ "dependencies": { "zod": "4.0.0", "shrap": "latest" } }');
  const packages = [{ name: "shrap", version: "latest", folder: "" }];
  expect((await verify({ test: save("good.xml") })).results).toMatchObject({ packages });

  write(
    "bin/pnpm",
    '#!/bin/bash\ncase "$*" in *only*) echo "shrap: 404";; *) echo old;; esac\nexit 1',
  );
  execFileSync("chmod", ["+x", at("bin/pnpm")]);
  const path = { PATH: `${at("bin")}:${process.env.PATH}` };
  const app = { install: "pnpm install --frozen-lockfile", test: "true" };
  const { results } = await verify(app, path);
  expect(results).toEqual({ problem: "install_failed", message: "shrap: 404", packages });
});
