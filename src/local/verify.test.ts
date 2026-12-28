import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createTcp } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fingerprintOf } from "../core/environment.js";
import { failedStage } from "../core/test-report.js";
import { canRun, createProject, run } from "./local.fake.js";
import { evidenceSchema, type VerifyInput, verifyCandidate } from "./verify.js";
import { liveWorkers } from "./worker.js";

const xml = (inside: string) => `<testsuite>${inside}</testsuite>`;
const TESTS = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { add } = require("./add.cjs");
fs.mkdirSync("reports", { recursive: true });
const failed = add(1, 2) === 3 ? "" : '<failure message="wrong"/>';
fs.writeFileSync("reports/junit.xml", ${JSON.stringify(xml('<testcase name="AC1 adds">FAILED</testcase>'))}.replace("FAILED", failed));
process.exit(failed ? 1 : 0);`;
const forgeYml = (app: object) => JSON.stringify({ app });
const base = {
  "forge.yml": forgeYml({ install: "node install.cjs", test: "node tests.cjs" }),
  "install.cjs": 'require("node:fs").writeFileSync("installed.txt", "yes");',
  "tests.cjs": TESTS,
  "add.cjs": "exports.add = (a, b) => a - b;\n",
};
const good = { "add.cjs": "exports.add = (a, b) => a + b;\n" };

let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject(base);
});
afterEach(() => project.remove());

async function verify(
  { execution, workspace }: ReturnType<typeof project.candidate>,
  change: Partial<VerifyInput> = {},
) {
  const lines: string[] = [];
  const environment = { ...process.env, ANTHROPIC_API_KEY: "sk-of-the-person", GH_TOKEN: "gh-x" };
  const results = await verifyCandidate({
    ...{ run, environment, data: project.data, workspace, execution },
    log: (line) => lines.push(line),
    now: () => Date.parse("2026-12-28T10:00:00Z"),
    ...change,
  });
  const out = join(workspace.results, "verify-1");
  const read = (name: string) => readFileSync(join(out, name), "utf8");
  return { results, text: lines.join("\n"), out, read };
}

describe.skipIf(!canRun)("in real workers", () => {
  it("AC1 of #237 runs the tests of the patch, and says what they ran with", async () => {
    const one = project.candidate(good);
    const { results, read } = await verify(one);
    expect(results).toMatchObject({ report: { passed: 1, failed: 0, skipped: 0 } });
    expect(failedStage(results)).toBeUndefined();
    const evidence = evidenceSchema.parse(JSON.parse(read("evidence.json")));
    expect(evidence).toMatchObject({
      patch: one.loaded.candidate.patch.sha256,
      identity: one.loaded.candidate.identity,
      environment: { install: "node install.cjs", manager: { name: "npm" } },
      fingerprint: fingerprintOf(evidence.environment),
    });
    // The gigabyte of an install does not stay, and nothing changed in the repo of the person.
    expect(readdirSync(one.workspace.root)).not.toContain("verify-1");
    expect(project.git("status", "--porcelain")).toBe("");
    const own = (id: string) => id.startsWith(`${one.execution.run}-`);
    expect((await liveWorkers(run)).filter(own)).toEqual([]);
  }, 30_000);

  it("AC5 of #337 counts only a test that the patch adds", async () => {
    const criteriaOf = async (files: Record<string, string>) => {
      const { results } = await verify(project.candidate(files));
      return "report" in results ? results.report.tests.map(({ criteria }) => criteria) : results;
    };
    expect(await criteriaOf(good)).toEqual([[]]);
    const tests = TESTS.replace("AC1 adds", "AC1 adds two numbers");
    expect(await criteriaOf({ ...good, "tests.cjs": tests })).toEqual([["AC1"]]);
  }, 30_000);

  it("AC1 of #237 the commands have no login, and only the install has a way out", async () => {
    const packages = createTcp((socket) => {
      socket.on("error", () => {});
      socket.on("data", () => socket.end("a package"));
    });
    const other = createServer((_request, response) => response.end("not for a worker"));
    for (const server of [packages, other]) {
      await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    }
    const [{ port }, { port: otherPort }] = [packages, other].map(
      (one) => one.address() as AddressInfo,
    ) as [AddressInfo, AddressInfo];
    // Asks for each place, through the proxy when there is one, and directly.
    const look = `
const fs = require("node:fs"), http = require("node:http"), net = require("node:net");
const via = (path) => new Promise((done) => {
  const call = http.request({ host: "127.0.0.1", port: 3128, method: "CONNECT", path });
  call.on("connect", (response, socket, head) => {
    if (response.statusCode !== 200) return done(response.statusCode), socket.destroy();
    let text = head.toString(); socket.on("data", (part) => { text += part; });
    socket.on("close", () => done(text)); socket.write("get");
  });
  call.on("error", (error) => done(error.code)).end();
});
const direct = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port }, () => (done("open"), socket.destroy()));
  socket.on("error", (error) => done(error.code));
});
module.exports = async (name) => fs.writeFileSync("evidence-" + name + ".json", JSON.stringify({
  registry: await via("packages.test:${port}"), other: await via("127.0.0.1:${otherPort}"),
  local: await direct("127.0.0.1", ${otherPort}), internet: await direct("1.1.1.1", 443),
  env: process.env, home: fs.readdirSync("/home"), host: fs.existsSync("${project.repo}"),
}));`;
    project.remove();
    project = createProject({
      ...base,
      "look.cjs": look,
      "install.cjs": 'require("./look.cjs")("install");',
      "tests.cjs": `require("./look.cjs")("tests").then(() => {
        const fs = require("node:fs");
        for (const name of ["install", "tests"]) console.log("SEEN " + fs.readFileSync("evidence-" + name + ".json"));
        fs.mkdirSync("reports"); fs.writeFileSync("reports/junit.xml", '${xml('<testcase name="AC1 x"/>')}');
      });`,
    });
    try {
      const { read, text } = await verify(project.candidate(good), {
        packages: {
          endpoints: [{ host: "packages.test", port }],
          resolve: async () => ["127.0.0.1"],
          allowsAddress: () => true,
        },
      });
      const [install, tests] = [...read("output.log").matchAll(/^SEEN (.+)$/gm)].map(([, one]) =>
        JSON.parse(one ?? ""),
      );
      expect(install).toMatchObject({ registry: "a package", other: 403, host: false });
      expect(tests).toMatchObject({ registry: "ECONNREFUSED", other: "ECONNREFUSED", host: false });
      for (const seen of [install, tests]) {
        expect([seen.local, seen.internet]).toEqual(["ECONNREFUSED", "ENETUNREACH"]);
        expect(seen.home).toEqual(["worker"]);
        expect(JSON.stringify(seen.env)).not.toMatch(/sk-of-the-person|gh-x|ANTHROPIC|TOKEN/);
      }
      expect(text).toContain(`places that Forge does not allow: 127.0.0.1:${otherPort}`);
    } finally {
      packages.close();
      other.close();
    }
  }, 30_000);

  it("AC2 of #237 a report that the agent left, or put in its patch, does not count", async () => {
    const fake = xml('<testcase name="AC1 fake"/><testcase name="AC2 fake"/>');
    // In the patch, and in the checkout where the agent worked.
    const one = project.candidate({ ...good, "reports/junit.xml": fake, "installed.txt": "no" });
    writeFileSync(join(one.workspace.checkout, "reports/junit.xml"), fake);
    const { results } = await verify(one);
    expect(JSON.stringify(results)).toContain("AC1 adds");
    expect(JSON.stringify(results)).not.toContain("fake");

    const silent = project.candidate({ ...good, "reports/junit.xml": fake, "tests.cjs": "" });
    const without = await verify(silent);
    expect(without.results).toEqual({ problem: "no_junit" });
    expect(failedStage(without.results)?.stage).toBe("report");
  }, 30_000);

  it.each([
    ["the install", { "install.cjs": "process.exit(3)" }, "install", /install command failed/],
    ["a test", { "add.cjs": "exports.add = () => 9" }, "tests", /1 tests failed/],
    [
      "a test command that hangs",
      { "tests.cjs": "setInterval(() => {}, 9)" },
      "report",
      /no JUnit/,
    ],
    [
      "a broken report",
      {
        "tests.cjs":
          'const fs = require("node:fs"); fs.mkdirSync("reports"); fs.writeFileSync("reports/junit.xml", "<testsuite><testcase")',
      },
      "report",
      /broken/,
    ],
    ["a report without tests", { "tests.cjs": "process.exit(1)" }, "report", /no JUnit/],
  ] as const)(
    "AC3 of #237 names the stage of %s, and does not call it a success",
    async (_name, files, stage, reason) => {
      const { results, text } = await verify(project.candidate({ ...good, ...files }), {
        limits: { installMs: 5_000, testMs: 1_500 },
      });
      expect(failedStage(results)).toEqual({ stage, reason: expect.stringMatching(reason) });
      if (stage === "install") expect(text).not.toContain("Running: node tests.cjs");
    },
    30_000,
  );

  it("AC3 of #237 names a check that failed, and a program with too much memory", async () => {
    project.remove();
    const checks = ["node check.cjs"];
    project = createProject({
      ...base,
      "check.cjs": "process.exit(1)",
      "forge.yml": forgeYml({ install: "true", test: "node tests.cjs", checks }),
    });
    const { results } = await verify(project.candidate(good));
    expect(failedStage(results)).toEqual({ stage: "checks", reason: '"node check.cjs" failed.' });
  }, 30_000);

  it("stops at once, and leaves nothing that says it is done", async () => {
    const one = project.candidate({ ...good, "tests.cjs": "setInterval(() => {}, 9)" });
    const stop = new AbortController();
    const starting = verify(one, {
      signal: stop.signal,
      log: (line) => {
        if (line.includes("tests.cjs")) setTimeout(() => stop.abort(), 300);
      },
    });
    await expect(starting).rejects.toThrow(/abort/i);
    expect(existsSync(join(one.workspace.results, "verify-1/evidence.json"))).toBe(false);
    expect(readdirSync(one.workspace.root)).not.toContain("verify-1");
  }, 30_000);

  it("AC2 of #235 refuses a patch that changes the package manager", async () => {
    const one = project.candidate({ "package.json": '{"packageManager":"pnpm@9.0.0"}' });
    await expect(verify(one)).rejects.toThrow(/^toolchain: The patch changes "packageManager"/);
  }, 30_000);
});
