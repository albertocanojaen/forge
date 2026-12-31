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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stateOf } from "../core/execution.js";
import { createRun } from "../daemon/run.js";
import { userEnvironment } from "../daemon/service.js";
import { dataFolder } from "../server/repo-list.js";
import type { AdmissionGitHub } from "./admission.js";
import { type LocalOptions, local } from "./command.js";
import { openJournal } from "./journal.js";
import { now } from "./local.fake.js";
import { liveWorkers, missingCapability } from "./worker.js";

const env = userEnvironment(process.env);
const run = createRun(env);
const real = dataFolder(process.env);
const canRun =
  !(await missingCapability({ run, data: real })) || process.env.FORGE_WORKER_TEST === "1";

const demo = join(import.meta.dirname, "../../examples/demo-app");
let root: string;
let clone: string;
let baseSha: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    ...{ cwd: clone, encoding: "utf8" },
  }).trim();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-preview-test-"));
  clone = join(root, "clone");
  mkdirSync(join(clone, "examples"), { recursive: true });
  execFileSync("cp", ["-r", demo, join(clone, "examples/demo-app")]);
  writeFileSync(join(clone, "forge.yml"), "agent: { max_usd: 0.5 }\n");
  writeFileSync(join(clone, "package.json"), '{"packageManager":"pnpm@10.1.2"}');
  writeFileSync(join(clone, "pnpm-lock.yaml"), "");
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  baseSha = git("rev-parse", "HEAD");
  // What the person works on now.
  writeFileSync(join(clone, "forge.yml"), "agent: { max_usd: 0.4 }\n");
  writeFileSync(join(clone, "mine.txt"), "mine\n");
  mkdirSync(join(root, "data"));
  for (const name of ["images", "programs"]) {
    symlinkSync(join(real, name), join(root, "data", name));
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const story = readFileSync(join(demo, "stories/easy.md"), "utf8").replace(/^---[\s\S]*?---\n/, "");
const AGENT = `const fs = require("node:fs");
fs.appendFileSync("examples/demo-app/cart.ts", "// changed\\n");
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false,
  total_cost_usd: 0.12, result: "Done." }));`;

const ASKS = AGENT.replace(
  '"Done."',
  JSON.stringify('{"questions":[{"about":["AC1"],"question":"With tax?"}]}'),
);

/** The command with a person who answers, a fake GitHub, and a script of Node as Claude Code. */
async function forge(args: string[], change: Partial<LocalOptions> = {}, script = AGENT) {
  const program = join(root, "claude");
  writeFileSync(program, `#!/usr/bin/env node\n${script}`, { mode: 0o755 });
  const lines: string[] = [];
  const asked: string[] = [];
  const calls: string[] = [];
  const answers: AdmissionGitHub = {
    me: async () => ({ id: 7, login: "ana" }),
    defaultBranch: async () => "main",
    issue: async () => ({ open: true, title: "Show the\ntotal\u001b[31m", body: story }),
    permissionOf: async () => "write",
    readFile: async (path, sha) => git("show", `${sha}:${path}`),
    branchTip: async () => baseSha,
    openPullRequests: async () => [],
    openBlockers: async () => [],
    commentsBefore: async () => [],
  };
  const github = new Proxy(answers, {
    get(target, name: keyof AdmissionGitHub) {
      // `await` looks for it.
      if (String(name) !== "then") calls.push(name);
      return target[name];
    },
  });
  const code = await local({
    ...{ args, folder: clone, log: (line) => lines.push(line), run, data: join(root, "data"), now },
    environment: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ANTHROPIC_API_KEY: "k" },
    ask: async (question) => {
      asked.push(question);
      return true;
    },
    github: async () => github,
    agent: { program },
    ...change,
  });
  return { code, text: lines.join("\n"), asked, calls };
}
const attempts = () => {
  const folder = join(root, "data/attempts");
  return existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [];
};
const entry = (attempt: string) => {
  const found = openJournal({ data: join(root, "data") }).read(
    Number(attempt.split("/").at(-1)?.split("-")[0]),
  );
  if (!found) throw new Error("no such run");
  return found;
};
const state = (attempt: string) => entry(attempt).execution;
/** The files of the person and their state in Git. */
const own = () => [
  git("status", "--porcelain"),
  git("rev-parse", "HEAD"),
  git("for-each-ref"),
  readFileSync(join(clone, "forge.yml"), "utf8"),
];

describe.skipIf(!canRun)("in a real worker", () => {
  it("AC1 AC3 of #227 shows what will run and gives a patch, and changes nothing else", async () => {
    const before = own();
    const { code, text, asked, calls } = await forge(["preview", "o/r", "9"]);
    expect(code).toBe(0);
    for (const line of [
      ...["Repo:      o/r", "Issue:     #9 Show the total", `Base:      main at ${baseSha}`],
      ...["Agent:     claude-code, claude-sonnet-5-6", "Limit:     $0.5, 30 minutes"],
      ...["no test ran on it yet", "Changes: 1 file", "Cost:    about $0.12"],
    ]) {
      expect(text).toContain(line);
    }
    expect(text).not.toContain("\u001b");
    // It says what it will do before it asks, and the money comes after the yes.
    expect(asked.at(-1)).toBe("Start the agent?");
    const patch = /Patch: +(\S+)/.exec(text)?.[1] ?? "";
    expect(readFileSync(patch, "utf8")).toContain("+// changed");
    git("apply", "--check", patch);
    const [attempt = ""] = attempts();
    expect(stateOf(state(attempt))).toBe("candidate");
    // Only questions reached GitHub, and nothing of the person changed.
    expect([...new Set(calls)].sort()).toEqual(
      [
        ...["branchTip", "defaultBranch", "issue", "me", "openBlockers", "openPullRequests"],
        ...["permissionOf", "readFile"],
      ].sort(),
    );
    expect(own()).toEqual(before);
  }, 30_000);

  it("AC1 AC2 of #411 an allowed Claude Code works here when the default agent cannot", async () => {
    writeFileSync(
      join(clone, "forge.yml"),
      "agent: { runtime: copilot }\nother_agents: [{ model: claude-haiku-5-5, max_usd: 0.4 }]\n",
    );
    git("commit", "--quiet", "--message", "agents", "forge.yml");
    baseSha = git("rev-parse", "HEAD");
    const { code, text } = await forge(["preview", "o/r", "9"]);
    expect(code).toBe(0);
    expect(text).toContain("Agent:     claude-code, claude-haiku-5-5");
    expect(text).toContain("Limit:     $0.4, 30 minutes");
    expect(text).toContain("Changes: 1 file");
    const [attempt = ""] = attempts();
    expect(state(attempt).runtime).toBe("claude-code");
  }, 30_000);

  it("AC2 AC3 of #227 an interrupted run leaves no worker and no patch that counts", async () => {
    const before = own();
    const stop = new AbortController();
    const starting = forge(
      ["preview", "o/r", "9"],
      { signal: stop.signal },
      `require("node:fs").writeFileSync("a.txt", "x"); setInterval(() => {}, 9);`,
    );
    let workers: string[] = [];
    for (let i = 0; i < 200 && workers.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const [attempt = ""] = attempts().map((path) => path.split("/").at(-1) ?? "");
      workers = (await liveWorkers(run)).filter((id) => attempt && id.startsWith(attempt));
    }
    expect(workers).toHaveLength(1);
    stop.abort();
    const { code, text } = await starting;
    expect(code).toBe(130);
    expect(text).toContain("No patch: You stopped the run.");
    expect(await liveWorkers(run)).not.toContain(workers[0]);
    const [attempt = ""] = attempts();
    expect(stateOf(state(attempt))).toBe("cancelled");
    expect(readdirSync(join(attempt, "results"))).not.toContain("candidate.json");
    expect(readdirSync(join(attempt, "results"))).not.toContain("changes.patch");
    expect(own()).toEqual(before);
  }, 30_000);

  it("AC3 of #227 an agent that fails, or touches a protected path, leaves no patch that counts", async () => {
    const before = own();
    const bad = AGENT.replace("examples/demo-app/cart.ts", "forge.yml");
    for (const [script, reason] of [
      ['console.error("boom"); process.exit(1);', /The agent stopped with an error/],
      [bad, /These paths cannot be changed by a run/],
      // AC7 of #400
      [
        ASKS,
        /because it has questions[\s\S]+1\. AC1: With tax\?[\s\S]+Correct the criteria in the text/,
      ],
    ] as const) {
      const { code, text } = await forge(["preview", "o/r", "9"], {}, script);
      expect(code).toBe(1);
      expect(text).toMatch(reason);
    }
    for (const attempt of attempts()) {
      expect(stateOf(state(attempt))).toBe("failed");
      expect(existsSync(join(attempt, "results/candidate.json"))).toBe(false);
    }
    expect(own()).toEqual(before);
  }, 30_000);

  it("AC2 of #227 starts nothing after a no", async () => {
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return !question.startsWith("Start");
    };
    const { code, text } = await forge(["preview", "o/r", "9"], { ask });
    expect([code, asked.length]).toEqual([1, 2]);
    expect(text).toContain("Nothing started.");
    const alone = await forge(["preview", "o/r", "9"], { ask: undefined });
    expect(alone.text).toContain("Nothing started, because nobody can answer here.");
    expect(attempts()).toEqual([]);
  }, 30_000);

  it("AC4 of #227 asks once for each repo, and says what can happen", async () => {
    const first = await forge(["preview", "o/r", "9"], {
      ask: async () => false,
    });
    expect(first.code).toBe(1);
    expect(first.calls).toEqual([]);
    const text = first.text.replace(/\s+/g, " ");
    expect(text).toContain("Somebody who can write issues can try to steer it");
    expect(text).toContain("The model service gets the source code of the repo");
    expect(text).toContain("Nothing is allowed.");

    const second = await forge(["preview", "o/r", "9"]);
    expect(second.asked[0]).toBe("Let stories of o/r run on this computer, for at most $5 each?");
    const third = await forge(["preview", "o/r", "9"]);
    expect(third.asked).toEqual(["Start the agent?"]);
    const other = await forge(["preview", "o/other", "9"], { ask: async () => false });
    expect(other.text).toContain("Nothing is allowed.");

    expect((await forge(["forbid", "o/r"])).code).toBe(0);
    const after = await forge(["preview", "o/r", "9"], { ask: async () => false });
    expect(after.text).toContain("Nothing is allowed.");
    // Less than the repo asks for.
    expect((await forge(["allow", "o/r", "0.1"])).code).toBe(0);
    const less = await forge(["preview", "o/r", "9"]);
    expect(less.text).toContain("asks for $0.5 for a run, and you allowed at most $0.1");
  }, 60_000);
});

describe("forge local check", () => {
  /** Nothing of a worker is on this computer, and nothing of Forge. */
  const bare: Partial<LocalOptions> = {
    run: async () => ({ code: 127, stdout: "", stderr: "" }),
    agent: undefined,
  };
  const failed = (text: string) => text.split("\n").filter((line) => line.startsWith("✗"));

  it("AC1 of #236 reports all of it without a service, and never shows the key", async () => {
    const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    const change = { ...bare, data: join(root, "empty") };
    const key = "sk-very-secret";
    const environment = { XDG_CONFIG_HOME: join(root, "config"), ANTHROPIC_API_KEY: key };
    const { text, calls } = await forge(["check", "o/r"], { ...change, environment });
    const ids = text.split("\n").flatMap((line) => /^[✓✗] (\w+):/.exec(line)?.[1] ?? []);
    expect(ids).toEqual(["isolation", "disk", "agent", "key", "toolchain", "grant"]);
    expect(text).toContain("✓ key: there is one");
    expect(text).not.toContain(key);
    expect(calls).toEqual([]);
    expect(offline).not.toHaveBeenCalled();
    offline.mockRestore();
    const none = await forge(["check"], { ...change, environment: { HOME: root } });
    expect(none.code).toBe(1);
    expect(none.text).toContain("✗ key: A local run needs a key");
  });

  it("AC2 of #236 a start stops with the same id and the same words", async () => {
    await forge(["allow", "o/r"]);
    const environment = { XDG_CONFIG_HOME: join(root, "config") };
    const said = async (change: Partial<LocalOptions>) => {
      const report = await forge(["check", "o/r"], change);
      const start = await forge(["preview", "o/r", "9"], change);
      expect([report.code, start.code]).toEqual([1, 1]);
      expect(start.asked).not.toContain("Start the agent?");
      return [failed(report.text)[0]?.slice(2), start.text.replace(/^Error: /, "")];
    };
    const [isolation, atStart] = await said(bare);
    expect(isolation).toMatch(/^isolation: /);
    expect(atStart).toBe(isolation);
    if (canRun) {
      const [key, stopped] = await said({ environment });
      expect(key).toMatch(/^key: /);
      expect(stopped).toBe(key);
      // Of the commit, because that is what a run gets.
      writeFileSync(join(clone, "package.json"), "{}");
      git("commit", "--quiet", "--message", "x", "package.json");
      baseSha = git("rev-parse", "HEAD");
      const report = await forge(["check", "o/r"]);
      const start = await forge(["preview", "o/r", "9"]);
      expect(start.text).toMatch(/^Error: toolchain: /);
      expect(`✗ ${start.text.slice("Error: ".length)}`).toBe(
        report.text.slice(report.text.indexOf("✗"), report.text.indexOf("\n✓ grant")),
      );
    }
    expect(attempts()).toEqual([]);
  });

  it("AC3 of #236 a repo that runs in CI is fine without a worker", async () => {
    const { code, text } = await forge(["check", "o/r"], bare);
    expect(code).toBe(0);
    expect(failed(text)[0]).toContain("isolation: ");
    expect(text).toContain("o/r runs in CI, which needs nothing of this.");
    await forge(["allow", "o/r"]);
    expect((await forge(["check", "o/r"], bare)).code).toBe(1);
  });
});

it("shows the commands for anything else", async () => {
  for (const args of [[], ["toString"], ["preview"], ["preview", "o/r", "x"], ["allow", "o"]]) {
    const { code, text } = await forge(args, {
      run: async () => ({ code: 0, stdout: "", stderr: "" }),
    });
    expect([code, text.split("\n")[0]]).toEqual([2, "Usage: forge local <command>"]);
  }
});
