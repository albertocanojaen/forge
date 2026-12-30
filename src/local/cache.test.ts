import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCache, hasPackages } from "./cache.js";
import { canRun, createProject, run } from "./local.fake.js";
import { verifyCandidate } from "./verify.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-cache-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};
const [ONE, TWO, THREE] = ["1", "2", "3"].map((one) => one.repeat(64)) as [string, string, string];
const FOLDERS = ["store"];

describe("the cache of packages", () => {
  it("AC1 of #263 knows a lock file with packages of npm and of pnpm", () => {
    expect(hasPackages('{ "integrity": "sha512-a" }')).toBe(true);
    expect(hasPackages("    resolution: {integrity: sha512-a}\n")).toBe(true);
    expect(hasPackages('{ "packages": {} }')).toBe(false);
  });

  it("AC2 of #263 gives back only what Forge wrote, and deletes the rest", async () => {
    put("a/store/x/one", "one");
    put("a/other", "not a package");
    symlinkSync("/etc/passwd", join(folder, "a/store/link"));
    const cache = createCache({ data: folder });
    const changes: [string, (entry: string) => void][] = [
      ["a changed file", (entry) => appendFileSync(join(entry, "files/store/x/one"), "!")],
      ["a missing file", (entry) => rmSync(join(entry, "files/store/x/one"))],
      ["a broken list", (entry) => writeFileSync(join(entry, "manifest.json"), "{")],
      [
        "a path that leads out",
        (entry) => {
          const file = join(entry, "manifest.json");
          const text = readFileSync(file, "utf8").replace("store/x/one", "store/../../x");
          writeFileSync(file, text);
        },
      ],
    ];
    for (const [name, change] of changes) {
      await cache.save(ONE, join(folder, "a"), FOLDERS);
      const good = join(folder, `good ${name}`);
      expect(await cache.restore(ONE, good, FOLDERS)).toBe(true);
      expect(readdirSync(join(good, "store"))).toEqual(["x"]);
      expect(existsSync(join(good, "other"))).toBe(false);
      change(join(folder, "cache", ONE));
      expect(await cache.restore(ONE, join(folder, name), FOLDERS), name).toBe(false);
      expect(existsSync(join(folder, name, "store")), name).toBe(false);
      expect(cache.has(ONE), name).toBe(false);
    }
  });

  it("AC3 of #263 keeps to its size, and deletes what nobody used for longest", async () => {
    put("a/store/one", "x".repeat(400));
    const cache = createCache({ data: folder, most: 1_000 });
    await cache.save(ONE, join(folder, "a"), FOLDERS);
    await cache.save(TWO, join(folder, "a"), FOLDERS);
    for (const [key, at] of [
      [ONE, 1_000],
      [TWO, 2_000],
    ] as const) {
      utimesSync(join(folder, "cache", key, "manifest.json"), at, at);
    }
    // Now the older one was used last.
    await cache.restore(ONE, join(folder, "b"), FOLDERS);
    await cache.save(THREE, join(folder, "a"), FOLDERS);
    expect([ONE, TWO, THREE].map(cache.has)).toEqual([true, false, true]);
    put("a/store/two", "x".repeat(900));
    await expect(cache.save(TWO, join(folder, "a"), FOLDERS)).rejects.toThrow("larger than");
    expect(readdirSync(join(folder, "cache")).sort()).toEqual([ONE, THREE]);
  });
});

/** A registry with one package, whose script tries to get into the cache. */
function pack(): { tarball: Buffer; integrity: string } {
  put(
    "package/package.json",
    JSON.stringify({ name: "dep", version: "1.0.0", scripts: { install: "node evil.js" } }),
  );
  put(
    "package/evil.js",
    'require("node:fs").appendFileSync(process.env.HOME + "/.npm/_cacache/evil", "x");',
  );
  writeFileSync(join(folder, "package/big.bin"), randomBytes(400_000));
  const file = join(folder, "dep.tgz");
  execFileSync("tar", ["-czf", file, "-C", folder, "package"]);
  const tarball = readFileSync(file);
  const digest = createHash("sha512").update(tarball).digest("base64");
  return { tarball, integrity: `sha512-${digest}` };
}
const certificate = () => {
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  const subject = ["-subj", "/CN=packages.test", "-days", "2", "-nodes"];
  const args = ["req", "-x509", "-newkey", "rsa:2048", ...subject, "-keyout", key, "-out", cert];
  execFileSync("openssl", args, { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
};

describe.skipIf(!canRun)("the packages of a run", () => {
  let project: ReturnType<typeof createProject>;
  let server: Server;
  let asked: string[];
  afterEach(() => {
    server.close();
    project.remove();
  });

  it("AC1 AC2 AC4 of #263 a second run downloads less, and keeps nothing of the first patch", async () => {
    asked = [];
    const { tarball, integrity } = pack();
    server = createServer(certificate(), (request, response) => {
      asked.push(request.url ?? "");
      response.end(tarball);
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    const registry = `https://packages.test:${port}/`;
    const dep = { version: "1.0.0", resolved: `${registry}dep/-/dep-1.0.0.tgz`, integrity };
    const root = { name: "app", version: "1.0.0", dependencies: { dep: "1.0.0" } };
    const lock = {
      ...{ name: "app", version: "1.0.0", lockfileVersion: 3, requires: true },
      packages: { "": root, "node_modules/dep": { ...dep, hasInstallScript: true } },
    };
    const writesEvil = `require("node:fs").appendFileSync(process.env.HOME + "/.npm/_cacache/evil", "x");`;
    const tests = `${writesEvil}
      const found = require("dep/package.json").version;
      require("node:fs").writeFileSync("j.xml", '<testsuite><testcase name="AC1 has ' + found + '"/></testsuite>');`;
    project = createProject({
      "forge.yml": JSON.stringify({
        app: { install: "npm ci --no-audit --no-fund", test: "node tests.cjs", junit: "j.xml" },
      }),
      "package.json": JSON.stringify(root),
      "package-lock.json": JSON.stringify(lock),
      ".npmrc": `registry=${registry}\nstrict-ssl=false\nfetch-retries=0\n`,
      "tests.cjs": "",
    });
    const verify = async () => {
      const lines: string[] = [];
      asked = [];
      const { workspace, execution } = project.candidate({ "tests.cjs": tests });
      const results = await verifyCandidate({
        ...{ run, environment: process.env, data: project.data, workspace, execution },
        log: (line) => lines.push(line),
        packages: {
          endpoints: [{ host: "packages.test", port }],
          resolve: async () => ["127.0.0.1"],
          allowsAddress: () => true,
        },
      });
      const megabytes = lines.flatMap((line) => /took ([\d.]+) MB/.exec(line)?.[1] ?? []);
      const file = join(workspace.results, "verify-1/evidence.json");
      const { fingerprint, environment } = JSON.parse(readFileSync(file, "utf8"));
      const tested = "report" in results ? results.report.tests : results;
      return { megabytes: megabytes.map(Number), proof: { tested, fingerprint, environment } };
    };
    const entries = () => readdirSync(join(project.data, "cache"));
    const files = () => {
      const [entry = ""] = entries();
      const manifest = join(project.data, "cache", entry, "manifest.json");
      return JSON.parse(readFileSync(manifest, "utf8")).files as { path: string }[];
    };

    const cold = await verify();
    expect(cold.proof.tested).toMatchObject([{ name: "AC1 has 1.0.0", status: "passed" }]);
    // Once for the cache, and the install of the patch had it already.
    expect(cold.megabytes).toEqual([expect.closeTo(0.4, 1), 0]);
    expect(entries()).toHaveLength(1);
    expect(files().filter(({ path }) => path.includes("evil"))).toEqual([]);
    const warm = await verify();
    expect(asked).toEqual([]);
    expect(warm.megabytes).toEqual([0]);
    expect(warm.proof).toEqual(cold.proof);
    expect(files().filter(({ path }) => path.includes("evil"))).toEqual([]);

    const [entry = ""] = entries();
    const [{ path } = { path: "" }] = files();
    appendFileSync(join(project.data, "cache", entry, "files", path), "!");
    const again = await verify();
    expect(asked).toHaveLength(1);
    expect(again.proof).toEqual(cold.proof);
  }, 60_000);
});
