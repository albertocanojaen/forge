import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ExplainedError } from "./core/failure.js";
import { NPM_NAME } from "./core/version.js";
import { parseWorkItem } from "./core/work-item.js";
import type { Run } from "./daemon/run.js";
import { writeRunning } from "./daemon/running.js";
import { createService, unitText } from "./daemon/service.js";
import { openJournal } from "./local/journal.js";
import { createUpdater, OWN_VERSION, update } from "./update.js";

let root: string;
let folder: string;
let calls: string[];
let state: "active" | "inactive" | "activating";
let npm: { code: number; stderr: string };
/** What the service does when it starts again. */
let restarted: () => void;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-update-"));
  folder = join(root, "lib", NPM_NAME);
  mkdirSync(folder, { recursive: true });
  calls = [];
  state = "active";
  npm = { code: 0, stderr: "" };
  restarted = () => writeRunning(data(), read(), 7);
  put("0.1.0-beta.4");
  writeFileSync(join(root, "unit"), unitText({ node: "/n", cli: "/c", environment: {} }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const data = () => join(root, "data");
const put = (version: string) =>
  writeFileSync(join(folder, "package.json"), JSON.stringify({ version }));
const read = () => JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version;
const run: Run = async (program, args) => {
  const text = [program.split("/").at(-1), ...args].join(" ");
  calls.push(text);
  const answer = { code: 0, stdout: "", stderr: "" };
  if (text === "npm root --global") return { ...answer, stdout: `${join(root, "lib")}\n` };
  if (args[0] === "install") {
    if (npm.code === 0) put(args.at(-1)?.split("@").at(-1) ?? "");
    return { ...answer, ...npm };
  }
  if (args.includes("show")) {
    return { ...answer, stdout: `ActiveState=${state}\nMainPID=${state === "active" ? 7 : 0}\n` };
  }
  if (args.includes("restart")) restarted();
  return answer;
};
type Change = { yes?: boolean; sources?: Record<string, string>; tags?: object };
async function forge(args: string[] = [], { yes, sources = {}, tags }: Change = {}) {
  const lines: string[] = [];
  const asked: string[] = [];
  const answer = tags ?? { latest: "0.0.0-stage", beta: "0.1.0-beta.5" };
  const code = await update({
    args,
    log: (line) => lines.push(line),
    ask:
      yes === undefined
        ? undefined
        : async (question) => {
            asked.push(question);
            return yes;
          },
    updater: createUpdater({
      ...{ run, data: data(), folder, node: join(root, "node"), wait: async () => {} },
      service: createService(run, join(root, "unit")),
      fetch: async () => Response.json(answer),
    }),
    repos: () => Object.keys(sources),
    sourceOf: async (repo) => {
      const ref = sources[repo];
      if (!ref) throw new ExplainedError("No access.");
      return { repo: "f/forge", ref };
    },
    commit: () => "new",
  });
  return { code, asked, text: lines.join("\n") };
}
const installs = () => calls.filter((call) => /install|restart/.test(call));

it("AC1 of #331 shows both versions and changes nothing without a yes", async () => {
  for (const yes of [false, undefined]) {
    const { code, text } = await forge([], yes === undefined ? {} : { yes });
    expect(code).toBe(1);
    expect(text).toContain(
      "Installed:  0.1.0-beta.4\nNew:        0.1.0-beta.5\nNotes:      https://",
    );
    expect(text).toContain("Nothing changed");
  }
  expect(installs()).toEqual([]);
  const newest = await forge([], { yes: true, tags: { beta: "0.1.0-beta.4" } });
  expect(newest).toMatchObject({ code: 0, asked: [] });
  expect(newest.text).toContain("0.1.0-beta.4 is the newest version.");
});

it("AC2 of #331 installs exactly that version, and the service goes on with it", async () => {
  const { code, text, asked } = await forge([], { yes: true });
  expect(code).toBe(0);
  expect(asked).toEqual(["Install Forge 0.1.0-beta.5 and start the service again?"]);
  expect(installs()).toEqual([
    `npm install --global ${NPM_NAME}@0.1.0-beta.5`,
    "systemctl --user restart forge.service",
  ]);
  expect(text).toContain("Forge 0.1.0-beta.5 is installed. The service runs it too.");
});

it("AC2 of #331 leaves a stopped service stopped", async () => {
  state = "inactive";
  const { code, asked } = await forge([], { yes: true });
  expect([code, asked]).toEqual([0, ["Install Forge 0.1.0-beta.5?"]]);
  expect(installs()).toHaveLength(1);
});

it("AC3 of #331 changes nothing while a local run works", async () => {
  const body = "## Acceptance criteria\n\n- AC1: x";
  const workItem = parseWorkItem({ issue: 9, title: "x", body, baseSha: "1".repeat(40) });
  const claimed = openJournal({ data: data() }).claim({
    ...{ repository: "o/r", runtime: "claude-code", workItem, limit: 1 },
    request: { clone: "/c", baseBranch: "main", textDigest: "d", head: null, by: "service" },
  });
  if (!claimed.acquired) throw new Error("no run");
  const { lease } = claimed;
  const refused = async () => {
    const { code, text, asked } = await forge([], { yes: true });
    expect([code, asked]).toEqual([1, []]);
    expect(text).toContain(`Run ${lease.run} works on o/r#9 or waits for it`);
    expect(installs()).toEqual([]);
  };
  lease.enter("implementing");
  await refused();
  lease.enter("failed");
  expect((await forge([], { yes: true })).code).toBe(0);
});

it("AC3 of #331 waits for a story that the service has not started yet", async () => {
  const body = "## Acceptance criteria\n\n- AC1: x";
  const workItem = parseWorkItem({ issue: 9, title: "x", body, baseSha: "1".repeat(40) });
  const claimed = openJournal({ data: data() }).claim({
    ...{ repository: "o/r", runtime: "claude-code", workItem, limit: 1 },
    request: { clone: "/c", baseBranch: "main", textDigest: "d", head: null, by: "service" },
  });
  if (claimed.acquired) claimed.lease.handOver();
  expect((await forge([], { yes: true })).code).toBe(1);
  expect(installs()).toEqual([]);
});

it("AC4 of #331 goes back to an older version, and says how when the service does not start", async () => {
  const older = await forge(["0.1.0-beta.3"], { yes: true });
  expect(older.code).toBe(0);
  expect(older.text).toContain("Older:      0.1.0-beta.3");
  // That one can be too old to have this command.
  expect(older.text).toContain(`To come back: npm install --global ${NPM_NAME}@0.1.0-beta.4`);
  expect(read()).toBe("0.1.0-beta.3");
  restarted = () => {
    state = "activating";
  };
  const { code, text } = await forge(["0.1.0-beta.5"], { yes: true });
  expect(code).toBe(1);
  expect(text).toContain("its service does not run");
  expect(text).toContain("`forge update 0.1.0-beta.3`");
  for (const wrong of [["latest"], ["--force"], ["0.1.0", "x"]]) {
    expect((await forge(wrong, { yes: true })).text).toContain("Usage: forge update [VERSION]");
  }
});

it("AC4 of #331 says what is still there when npm fails, and does not touch the service", async () => {
  npm = { code: 1, stderr: "npm error EACCES" };
  const { code, text } = await forge([], { yes: true });
  expect(code).toBe(1);
  expect(text).toContain("npm error EACCES\nForge 0.1.0-beta.4 is still there.");
  expect(installs()).toHaveLength(1);
});

it("AC5 of #331 lists the repos with another Forge, and changes none", async () => {
  const sources = { "o/old": "old", "o/new": "new", "o/gone": "" };
  const { code, text } = await forge([], { yes: true, sources });
  expect(code).toBe(0);
  expect(text).toContain("\n  o/old\n  o/gone (not known: No access.)\n");
  expect(text).not.toContain("o/new");
  expect(text).toContain("forge init");
});

it("AC6 of #331 says that the service is older, also when it cannot say its version", async () => {
  const tags = { beta: "0.1.0-beta.4" };
  expect((await forge([], { tags })).text).toContain("still runs an older version");
  writeRunning(data(), "0.1.0-beta.3", 7);
  expect((await forge([], { tags })).text).toContain("still runs Forge 0.1.0-beta.3");
  writeRunning(data(), "0.1.0-beta.4", 7);
  expect((await forge([], { tags })).text).not.toContain("still runs");
});

it("updates nothing that npm did not install", async () => {
  folder = join(root, "source");
  mkdirSync(folder);
  put("0.1.0-beta.4");
  const { code, text } = await forge([], { yes: true });
  expect(code).toBe(1);
  expect(text).toContain("npm did not install it there");
  expect(installs()).toEqual([]);
});

it("AC4 of #332 gives the page what works, and says why it cannot update", async () => {
  const look = (answer: () => Response) =>
    createUpdater({
      ...{ run, data: data(), folder, node: join(root, "node"), wait: async () => {} },
      ...{ service: createService(run, join(root, "unit")), fetch: async () => answer() },
    }).look();
  const good = () => Response.json({ beta: "0.1.0-beta.5" });
  const service = { running: true, version: undefined, isOld: true };
  expect(await look(good)).toEqual({
    ...{ own: OWN_VERSION, installed: "0.1.0-beta.4", service, newest: "0.1.0-beta.5" },
    notes: "https://github.com/albertocanojaen/forge/releases/tag/v0.1.0-beta.5",
  });
  const offline = await look(() => new Response("", { status: 503 }));
  expect(offline).toMatchObject({ installed: "0.1.0-beta.4", service });
  expect(offline.problem).toContain("could not ask npm");
  folder = join(root, "source");
  mkdirSync(folder);
  put("0.1.0-beta.4");
  const other = await look(good);
  expect(other).toMatchObject({ newest: "0.1.0-beta.5" });
  expect(other.problem).toContain("npm did not install it there");
});
