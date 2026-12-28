import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const tsc = join(root, "node_modules/typescript/bin/tsc");
const commands = [
  "init",
  "harness",
  "ui",
  "daemon",
  "local",
  "update",
  "check",
  "replay",
  "export",
  "gate",
  "implement",
  "publish",
  "verify",
  "review",
  "judge",
  "report",
  "admit",
  "conclude",
  "board",
];

describe("the built CLI", () => {
  let outDir: string;

  beforeAll(() => {
    outDir = join(mkdtempSync(join(tmpdir(), "forge-build-")), "dist");
    mkdirSync(outDir);
    writeFileSync(join(outDir, "package.json"), '{ "type": "module" }');
    symlinkSync(join(root, "node_modules"), join(outDir, "node_modules"));
    execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", outDir], {
      cwd: root,
    });
  }, 60_000);

  afterAll(() => rmSync(dirname(outDir), { recursive: true, force: true }));

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(outDir, "cli.js"), ...args], { encoding: "utf8", env: {} });

  it.each(["init", "ui", "daemon", "local", "update", "check", "replay", "export"])(
    "AC2 of #23 shows the help for %s --help",
    (name) => {
      const { status, stdout } = run(name, "--help");
      expect([status, stdout]).toEqual([0, run("--help").stdout]);
    },
  );

  it("AC2 lists every command with --help", () => {
    const result = run("--help");
    expect(result.status).toBe(0);
    const listed = [...result.stdout.matchAll(/^ {2}([a-z]+) /gm)].map((match) => match[1]);
    expect(listed).toEqual(commands);
  });

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)(
    "AC5 of #114 ends the agent when `forge ui` gets %s",
    async (name, status) => {
      const folder = mkdtempSync(join(outDir, "ui-"));
      const put = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text, { mode: 0o755 });
      };
      put(join(outDir, "ui/index.html"), "");
      put(join(outDir, "commit"), "c".repeat(64));
      put(join(dirname(outDir), ".github/ISSUE_TEMPLATE/story.md"), "story");
      put(join(folder, "codex"), '#!/bin/sh\necho $$ > "$HOME/pid"\nwhile :; do sleep 0.1; done\n');
      // So that no browser opens.
      put(join(folder, "xdg-open"), "#!/bin/sh\n");
      const env = { HOME: folder, PATH: `${folder}:/usr/bin:/bin` };
      const child = spawn(process.execPath, [join(outDir, "cli.js"), "ui"], { env });
      const closed = new Promise((resolve) => child.once("exit", resolve));
      try {
        const url = await new Promise<string>((resolve) => {
          let text = "";
          child.stdout.on("data", (chunk) => {
            text += chunk;
            const found = /http:\S+/.exec(text)?.[0];
            if (found) resolve(found);
          });
        });
        const body = JSON.stringify({ agent: "codex", cols: 80, rows: 24 });
        const start = await fetch(`${url}api/plans/o/r/1/agent/start`, { method: "POST", body });
        expect(start.status).toBe(200);
        const file = join(folder, "pid");
        await expect.poll(() => existsSync(file) && readFileSync(file, "utf8")).toMatch(/\d+\n/);
        child.kill(name);
        expect(await closed).toBe(status);
        expect(() => process.kill(Number(readFileSync(file, "utf8")), 0)).toThrow("ESRCH");
      } finally {
        child.kill("SIGKILL");
      }
    },
    15_000,
  );

  it("ends without an error when the reader stops early", async () => {
    const child = spawn(process.execPath, [join(outDir, "cli.js"), "--help"], { env: {} });
    child.stdout.destroy();
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const code = await new Promise((resolve) => child.once("close", resolve));
    expect([code, errors]).toEqual([0, ""]);
  });

  it("AC1 verify stops outside GitHub Actions", () => {
    const result = run("verify");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FORGE_COMMIT");
  });

  it.each([[[]], [["toString"]]])("exits with code 2 and points to the help for %j", (args) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Usage: forge|forge --help/);
  });

  it("AC5 implement stops when the job has a GitHub token", () => {
    const result = spawnSync(process.execPath, [join(outDir, "cli.js"), "implement"], {
      cwd: outDir,
      env: { ANTHROPIC_API_KEY: "k", FORGE_CHECKOUT: root, GITHUB_TOKEN: "secret", PATH: "/bin" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("GITHUB_TOKEN is set");
    expect(result.stderr).not.toContain("secret");
  });

  it("AC4 publish stops outside GitHub Actions", () => {
    const result = run("publish");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing or wrong environment variables");
  });

  describe("gate", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const workItem = () => join(outDir, "work-item.json");

    /** Runs the gate against a fake GitHub on this machine. */
    async function gate(permission: string, token = "secret-token", read = true) {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(`${request.method} ${request.url}`);
        if (request.url?.endsWith("/permission")) {
          response.end(JSON.stringify({ permission, user: { id: 7 } }));
        } else if (read && request.url?.includes("/contents/?ref=")) {
          response.end("[]");
        } else if (request.url?.includes("/pulls?")) {
          response.end("[]");
        } else {
          response.writeHead(request.method === "POST" ? 201 : 404).end("{}");
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const eventFile = join(outDir, "event.json");
      const event = {
        action: "labeled",
        label: { name: "forge:ready" },
        issue: { number: 6, title: "A title", body: "## Acceptance criteria\n- one" },
        sender: { id: 7, login: "ana" },
      };
      writeFileSync(eventFile, JSON.stringify(event));
      writeFileSync(workItem(), "left from an earlier run");
      writeFileSync(join(outDir, "output"), "");
      const env = {
        GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_OUTPUT: join(outDir, "output"),
        GITHUB_REF_NAME: "main",
        GITHUB_REPOSITORY: "o/r",
        GITHUB_SERVER_URL: "https://github.test",
        GITHUB_SHA: sha,
        GITHUB_TOKEN: token,
      };
      const args = [join(outDir, "cli.js"), "gate"];
      const result = await new Promise<{ code: unknown; stderr: string }>((resolve) => {
        execFile(process.execPath, args, { cwd: outDir, env }, (error, _stdout, stderr) =>
          resolve({ code: error ? error.code : 0, stderr }),
        );
      });
      server.close();
      expect(result.stderr).not.toContain("secret-token");
      return { ...result, requests };
    }

    it("AC2 of #49 stops for a token with a line break, and does not show it", async () => {
      const { code, stderr, requests } = await gate("write", "half-one\nhalf-two");
      expect([code, requests]).toEqual([1, []]);
      expect(stderr).toContain("GITHUB_TOKEN");
      expect(stderr).not.toContain("half");
    });

    it("AC3 of #49 does not start when the job cannot read the repo", async () => {
      const { code, stderr } = await gate("write", "secret-token", false);
      expect(code).toBe(1);
      expect(stderr).toContain("could not read `forge.yml`");
    });

    it("AC1 writes work-item.json with the base commit for a person with write access", async () => {
      const { code, requests } = await gate("write");
      expect(code).toBe(0);
      expect(JSON.parse(readFileSync(workItem(), "utf8"))).toMatchObject({
        issue: 6,
        criteria: [{ id: "AC1", text: "one" }],
        baseSha: sha,
      });
      expect(readFileSync(join(outDir, "output"), "utf8")).toBe(
        `base_sha=${sha}\nbase_branch=main\nagent=claude-code\nreview=false\nbudget=5\nstronger=false\n`,
      );
      expect(requests).toEqual([
        "GET /repos/o/r/collaborators/ana/permission",
        `GET /repos/o/r/contents/forge.yml?ref=${sha}`,
        `GET /repos/o/r/contents/?ref=${sha}`,
        "GET /repos/o/r/pulls?state=open&head=o%3Aforge%2Fissue-6",
      ]);
    });

    it("AC2 fails, leaves a reason and no work item for a person without write access", async () => {
      const { code, requests } = await gate("read");
      expect(code).toBe(1);
      expect(existsSync(workItem())).toBe(false);
      expect(requests).toHaveLength(1);
      expect(readFileSync(join(outDir, "failure.json"), "utf8")).toContain("write access");
    });

    it("AC4 fails outside GitHub Actions", () => {
      const args = [join(outDir, "cli.js"), "gate"];
      const result = spawnSync(process.execPath, args, { cwd: outDir, env: {}, encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("GITHUB_TOKEN");
    });
  });
});
