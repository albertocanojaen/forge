import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { createApi } from "../github/api.js";
import { digestOf } from "../github/starter.js";
import { configFile, createRepoList } from "../server/repo-list.js";
import type { AdmissionGitHub } from "./admission.js";
import { runDrills } from "./drill.js";
import { openJournal } from "./journal.js";
import { agentEnds, canRun, createProject, now, round, run } from "./local.fake.js";
import { createQueue } from "./queue.js";
import { createUnattended } from "./unattended.js";

const testsWith = (name: string) =>
  `require("node:fs").writeFileSync("j.xml", '<testsuite><testcase name="${name}"/></testsuite>');`;
const files = {
  "forge.yml":
    "agent: { max_usd: 0.5 }\napp: { install: 'true', test: node tests.cjs, junit: j.xml }\n",
  "tests.cjs": testsWith("it starts"),
};
const WORKS = `require("node:fs").writeFileSync("tests.cjs", ${JSON.stringify(testsWith("AC1 x"))}); ${agentEnds()}`;
const FAILS = "process.exit(1);";
const QUESTIONS = JSON.stringify({ questions: [{ about: ["AC1"], question: "With tax?" }] });
const ASKS = `console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false,
  total_cost_usd: 0.1, result: ${JSON.stringify(QUESTIONS)} }));`;
let project: ReturnType<typeof createProject>;
let answers: Partial<AdmissionGitHub>;
let attempts: number;

const environment = () => ({
  PATH: process.env.PATH,
  XDG_CONFIG_HOME: join(project.root, "config"),
});
const file = () => configFile(environment());
const repos = () => createRepoList(file());
const journal = () => openJournal({ data: project.data, now });
const states = () =>
  journal()
    .runs()
    .map(({ execution }) => stateOf(execution))
    .reverse();

const fine = async () => "fine";
const drill = (change = {}) =>
  runDrills({
    ...{ run, environment: environment(), data: project.data, version: "1.0.0" },
    drills: {
      ...{ isolation: fine, "stale-proof": fine, "duplicate-publication": fine, recovery: fine },
      ...change,
    },
  });
const quiet: typeof fetch = async (_address, init) =>
  Response.json(
    init?.method === "POST"
      ? { data: { repository: { issues: { nodes: [] } } } }
      : { workflow_runs: [] },
  );
const here = (version = "1.0.0") =>
  createUnattended({
    ...{ data: project.data, version, repos: repos(), now, token: async () => "t" },
    api: createApi({ token: async () => "t", fetch: quiet }),
    github: async () => ({ ...project.gitHub().answers, ...answers }),
    urlOf: () => `file://${project.repo}`,
  });
function service(agent = WORKS, unattended = here()) {
  const program = join(project.root, `agent-${Math.random()}`);
  writeFileSync(program, `#!/usr/bin/env node\n${agent}`, { mode: 0o755 });
  const lines: string[] = [];
  const queue = createQueue({
    ...{ run, data: project.data, grants: () => repos().grants(), agent: { program }, now },
    ...{ environment: environment(), unattended, log: (line) => lines.push(line) },
    github: async () => {
      attempts++;
      return { ...project.gitHub().answers, ...answers };
    },
  });
  return { queue, lines };
}
const textOf = async () => {
  const { title, body } = await project.gitHub().answers.issue(9);
  return digestOf(title, body);
};
const switchOn = async (dollars = 5) => {
  here().allow("o/r", dollars);
  await here().approve("o/r", 9, await textOf());
};

beforeEach(async () => {
  project = createProject(files);
  [answers, attempts] = [{}, 0];
  mkdirSync(join(project.root, "config/forge"), { recursive: true });
  writeFileSync(join(project.root, "config/forge/anthropic-key"), "sk", { mode: 0o600 });
  repos().save({ name: "Shop", repos: ["o/r"], parallel: 2 });
  repos().setGrant("o/r", {
    ...{ repo: "o/r", modes: ["local"], max_usd: 5, since: "2026-12-28T10:00:00Z" },
  });
  await drill();
});
afterEach(() => project.remove());

describe.skipIf(!canRun)("stories that start here by themselves", () => {
  it("AC2 of #262 builds the approved text once, and publishes nothing", async () => {
    await switchOn();
    expect(await here().state("o/r")).toMatchObject({ next: { number: 9, title: "Add a cart" } });
    const { queue, lines } = service();
    await round(queue);
    expect(states()).toEqual(["verified"]);
    expect(lines[0]).toMatch(/^Local run \d+: started by itself for #9$/);
    await round(queue);
    expect(states()).toEqual(["verified"]);
    expect((await here().state("o/r")).why).toBe("Every story that you approved had its run.");
  }, 30_000);

  it("AC1 of #262 settings for CI start nothing here", async () => {
    const autopilot = { repo: "o/r", goal: "MVP", max_per_day: 10, max_open_pulls: 2 };
    const since = "2026-12-28T10:00:00Z";
    const old = { ...autopilot, since, stopped: false, approved: [] };
    repos().setAutopilot("o/r", () => old);
    await round(service().queue);
    expect(states()).toEqual([]);
    expect(await here().state("o/r")).toMatchObject({ settings: undefined });
    expect(() => here().allow("o/r", 5)).toThrow("start automatically in CI");
  });

  const edited = { open: true, title: "Add a cart", body: "- AC1: Another text" };
  const offline = async () => {
    throw new ExplainedError("GitHub does not answer.");
  };
  const change = (next: Partial<AdmissionGitHub>) => () => {
    answers = next;
  };
  it.each<[string, () => void, string]>([
    ["edited", change({ issue: async () => edited }), "#9 waits. "],
    ["blocked", change({ openBlockers: async () => ["#4"] }), "#4"],
    ["too expensive for a day", () => here().allow("o/r", 0.4), "more than your limit of $0.40"],
    ["not approved any more", () => here().disapprove("o/r", 9), "Every story"],
    ["offline", change({ me: offline }), "GitHub does not answer."],
  ])(
    "AC2 of #262 starts no story that is %s",
    async (_name, happens, why) => {
      await switchOn();
      happens();
      const { queue, lines } = service();
      await round(queue);
      expect(states()).toEqual([]);
      expect(lines.join()).toContain(why);
    },
    30_000,
  );

  it("AC2 of #262 stops after two failures, until a person starts it again", async () => {
    await switchOn();
    const { queue, lines } = service(FAILS);
    for (let i = 0; i < 4; i++) {
      await round(queue);
      if (i < 3) await here().approve("o/r", 9, await textOf());
    }
    expect(states()).toEqual(["failed", "failed"]);
    expect(lines.join()).toContain("Two runs failed one after the other.");
    expect(readFileSync(file(), "utf8")).toContain("stopped: true");
    here().allow("o/r", 5);
    expect((await here().state("o/r")).next).toMatchObject({ number: 9 });
  }, 60_000);

  it("AC9 of #400 goes on after two runs that only asked", async () => {
    await switchOn();
    const { queue, lines } = service(ASKS);
    for (let i = 0; i < 3; i++) {
      await round(queue);
      if (i < 2) await here().approve("o/r", 9, await textOf());
    }
    expect(states()).toEqual(["failed", "failed", "failed"]);
    expect(lines.join()).toContain("1. AC1: With tax?");
    expect(lines.join()).not.toContain("Two runs failed");
  }, 60_000);

  it("AC3 of #262 starts nothing after a person switched it off or took the permission", async () => {
    await switchOn();
    // The service ended right after it chose the story.
    const lease = project.claimed();
    lease.note("Forge starts this by itself.");
    lease.handOver();
    here().forbid("o/r");
    await round(service().queue);
    expect(states()).toEqual(["cancelled"]);
    await switchOn();
    repos().setGrant("o/r");
    expect(repos().unattended()).toEqual([]);
    await round(service().queue);
    expect(states()).toEqual(["cancelled"]);
    expect(attempts).toBe(0);
  }, 30_000);

  it("AC4 of #262 starts nothing when a drill did not pass with this version", async () => {
    await switchOn();
    await round(service(WORKS, here("2.0.0")).queue);
    expect(states()).toEqual([]);
    await drill({
      recovery: async () => {
        throw new Error("It is broken.");
      },
    });
    const { queue, lines } = service();
    await round(queue);
    expect(states()).toEqual([]);
    expect(lines.join()).toContain('The drill "recovery" failed. It is broken.');
    here().forbid("o/r");
    expect(() => here().allow("o/r", 5)).toThrow('The drill "recovery" failed.');
    expect((await here().state("o/r")).problem).toContain('The drill "recovery" failed.');
  });

  it("AC2 of #262 approves only the text that the person read", async () => {
    here().allow("o/r", 5);
    await expect(here().approve("o/r", 9, "0".repeat(64))).rejects.toThrow("changed after you");
    expect(repos().unattended()[0]?.approved).toEqual([]);
  });
});
