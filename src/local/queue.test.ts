import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import type { Grant } from "../core/execution-policy.js";
import type { AdmissionGitHub } from "./admission.js";
import { openJournal } from "./journal.js";
import { agentEnds, canRun, createProject, now, round, run, until } from "./local.fake.js";
import { createQueue, type QueueOptions } from "./queue.js";
import { liveWorkers } from "./worker.js";

const testsWith = (name: string) =>
  `require("node:fs").writeFileSync("j.xml", '<testsuite><testcase name="${name}"/></testsuite>');`;
const files = {
  "forge.yml":
    "agent: { max_usd: 0.5 }\napp: { install: 'true', test: node tests.cjs, junit: j.xml }\n",
  "tests.cjs": testsWith("it starts"),
};
const WORKS = `require("node:fs").writeFileSync("tests.cjs", ${JSON.stringify(testsWith("AC1 x"))}); ${agentEnds()}`;
const grants: Grant[] = [
  { repo: "o/r", modes: ["local"], max_usd: 5, since: "2026-12-28T10:00:00Z" },
];
let project: ReturnType<typeof createProject>;
beforeEach(async () => {
  project = createProject(files);
  const folder = join(project.root, "config/forge");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "anthropic-key"), "sk-of-the-service", { mode: 0o600 });
  await project.forge(["allow", "o/r"]);
});
afterEach(() => project.remove());

const journal = () => openJournal({ data: project.data, now });
const stateOfRun = (id: number) => journal().state(id);
/** The service, with a script of Node as the agent. */
function service(change: Partial<QueueOptions> = {}, agent = WORKS) {
  const program = join(project.root, `service-${Math.random()}`);
  writeFileSync(program, `#!/usr/bin/env node\n${agent}`, { mode: 0o755 });
  const lines: string[] = [];
  const queue = createQueue({
    ...{ run, data: project.data, grants: () => grants, agent: { program }, now },
    environment: { PATH: process.env.PATH, XDG_CONFIG_HOME: join(project.root, "config") },
    github: async () => project.gitHub().github,
    log: (line) => lines.push(line),
    ...change,
  });
  return { queue, lines };
}
/** A person who queues the story, and closes the terminal. */
async function queued(issue = "9") {
  const { code, text } = await project.forge(["queue", "o/r", issue]);
  expect(code).toBe(0);
  return Number(/^Run (\d+) waits for the service/m.exec(text)?.[1]);
}

describe.skipIf(!canRun)("the service", () => {
  it("AC1 of #241 finishes the patch and the tests, and the CLI shows them by the run", async () => {
    const id = await queued();
    expect((await project.forge(["show", String(id)])).text).toContain("queued");
    const { queue, lines } = service();
    await round(queue);
    expect([stateOfRun(id), journal().read(id)?.reason]).toEqual(["verified", undefined]);
    const { code, text } = await project.forge(["show", String(id)]);
    expect(code).toBe(0);
    expect(text).toContain("✅ proven  AC1 It works.");
    expect(text).toContain("Local evidence, not from CI");
    expect(lines).toEqual([
      `Local run ${id}: started`,
      `Local run ${id}: the tests ran, and 1 of 1 criteria are proven`,
    ]);
    expect(journal().read(id)?.budget).toEqual({ limit: 0.5, spent: 0.12, whole: true });
    // The story is free, and nothing else starts.
    await round(queue);
    expect(journal().runs()).toHaveLength(1);
  }, 30_000);

  const SLOW = `setTimeout(() => { ${WORKS} }, 1500);`;
  const roomy = () => ({ memoryMb: 64_000, freeMb: 64_000, cpus: 64 });
  const states = () =>
    journal()
      .runs()
      .map((entry) => stateOf(entry.execution))
      .sort();

  it("AC1 of #261 runs two at once when a person and the computer allow it", async () => {
    for (const issue of ["9", "10", "11"]) await queued(issue);
    const { queue } = service({ workers: () => 2, machine: roomy }, SLOW);
    await queue.round();
    await until(() => states().filter((state) => state === "implementing").length === 2);
    await queue.round();
    expect(states()).toEqual(["implementing", "implementing", "queued"]);
    await queue.idle();
    expect(states()).toEqual(["queued", "verified", "verified"]);
  }, 30_000);

  it.each([
    ["AC4 of #261 without the setting", {}, roomy()],
    ["AC1 of #261 with few processors", { workers: () => 4 }, { ...roomy(), cpus: 6 }],
    ["AC1 of #261 with little memory", { workers: () => 4 }, { ...roomy(), memoryMb: 8_000 }],
    ["AC1 of #261 with little free memory", { workers: () => 4 }, { ...roomy(), freeMb: 900 }],
  ])(
    "%s one story runs at a time",
    async (_name, change, machine) => {
      for (const issue of ["9", "10"]) await queued(issue);
      const { queue } = service({ ...change, machine: () => machine }, SLOW);
      await queue.round();
      await until(() => states().includes("implementing"));
      await queue.round();
      expect(states()).toEqual(["implementing", "queued"]);
      const waits = machine.freeMb < 1_000 ? "900 MB of memory are free" : undefined;
      if (waits) expect(journal().runs()[0]?.reason).toContain(waits);
      await queue.idle();
    },
    30_000,
  );

  it("AC3 of #261 a story that waits says why, once, and starts when it can", async () => {
    const id = await queued();
    let why: string | undefined = "The budget of Shop for this month is spent.";
    const { queue, lines } = service({ places: { blocked: async () => why } });
    await round(queue);
    await round(queue);
    expect(journal().read(id)).toMatchObject({ reason: why, execution: { events: [] } });
    expect(lines).toEqual([`Local run ${id}: waits. ${why}`]);
    expect(project.attempts()).toEqual([]);
    why = undefined;
    await round(queue);
    expect([stateOfRun(id), journal().read(id)?.reason]).toEqual(["verified", undefined]);
  }, 30_000);

  it("AC2 of #259 a service that is older than the records does nothing, and says why", async () => {
    const id = await queued();
    const folder = join(project.data, "journal/runs", String(id));
    const [name = ""] = readdirSync(folder).sort().reverse();
    const text = readFileSync(join(folder, name), "utf8");
    const newer = text.replaceAll('"version": 1', '"version": 2');
    writeFileSync(join(folder, name), newer);
    const { queue, lines } = service();
    await queue.begin();
    await round(queue);
    expect(lines).toEqual([expect.stringContaining("Run `forge update`")]);
    expect(readFileSync(join(folder, name), "utf8")).toBe(newer);
    expect(project.attempts()).toEqual([]);
  }, 30_000);

  it("AC4 of #258 says that a run lost its process, and pays for no other one", async () => {
    const id = await queued();
    const { queue } = service({}, "throw new Error('No agent may start.');");
    // Another start of the computer.
    const owner = { boot: "before", pid: 1, started: "1" };
    const old = openJournal({ data: project.data, now, owner, isAlive: () => true });
    old.resume(id, { force: true }).enter("implementing");
    await round(queue);
    await round(queue);
    const entry = journal().read(id);
    expect(stateOfRun(id)).toBe("interrupted");
    expect(entry?.reason).toContain("Forge stopped while the agent worked");
    expect(entry?.execution.attempt).toBe(1);
    expect(entry?.budget.whole).toBe(false);
  }, 30_000);

  it.each<[string, Partial<AdmissionGitHub>, Grant[], RegExp]>([
    ["the grant is gone", {}, [], /^grant: You did not allow local runs for o\/r/],
    [
      "the grant is lower",
      {},
      grants.map((one) => ({ ...one, max_usd: 0.1 })),
      /^limit: .*allowed at most \$0\.1/,
    ],
    [
      "the text changed",
      {
        issue: async () => ({
          ...{ open: true, title: "Add a cart" },
          body: "## Acceptance criteria\n\n- AC1: It sends all keys.",
        }),
      },
      grants,
      /The issue changed after you approved it/,
    ],
    [
      "the issue is closed",
      { issue: async () => ({ open: false, title: "Add a cart", body: "" }) },
      grants,
      /not an open issue/,
    ],
  ])(
    "AC2 of #241 starts no agent when %s",
    async (_name, change, now, reason) => {
      const id = await queued();
      const { answers } = project.gitHub();
      const { queue, lines } = service({
        grants: () => now,
        github: async () => ({ ...answers, ...change }),
      });
      await round(queue);
      expect(journal().read(id)).toMatchObject({
        reason: expect.stringMatching(reason),
        budget: { spent: 0, whole: true },
      });
      expect(stateOfRun(id)).toBe("cancelled");
      expect(lines).toEqual([expect.stringContaining("did not start")]);
      expect(project.attempts()).toEqual([]);
    },
    30_000,
  );

  it("AC3 of #241 a story waits while another one works, and can be cancelled", async () => {
    const [first, second] = [await queued(), 0];
    const { queue } = service({}, "setInterval(() => {}, 9);");
    const working = round(queue);
    await until(async () => (await liveWorkers(run)).some((name) => name.startsWith(`${first}-`)));
    // Another story, because one story has only one run.
    const claimed = journal().claim({
      ...{ repository: "o/r", runtime: "claude-code", limit: 0.5 },
      workItem: { ...project.candidate({ "b.txt": "b" }).workItem, issue: 10 },
      request: {
        clone: project.repo,
        baseBranch: "main",
        textDigest: "x",
        head: null,
        by: "service",
      },
    });
    if (!claimed.acquired) throw new Error("The story is taken.");
    const waiting = claimed.lease.run + second;
    claimed.lease.handOver();
    const other = service();
    await round(other.queue);
    expect([stateOfRun(first), stateOfRun(waiting)]).toEqual(["implementing", "queued"]);
    expect((await project.forge(["cancel", String(waiting)])).text).toContain(
      "cancelled, $0.00 of",
    );
    await project.forge(["cancel", String(first)]);
    await working;
    await round(other.queue);
    expect(
      journal()
        .read(waiting)
        ?.execution.events.map(({ to }) => to),
    ).toEqual(["cancelled"]);
    expect(other.lines).toEqual([]);
  }, 30_000);

  it("waits without a key or without GitHub, and goes on when it is there", async () => {
    const id = await queued();
    const config = join(project.root, "config");
    const environment = { PATH: process.env.PATH, XDG_CONFIG_HOME: join(config, "none") };
    const without = service({ environment });
    await round(without.queue);
    await round(without.queue);
    expect(without.lines).toEqual([expect.stringMatching(/waits\. key: The service needs a key/)]);
    const offline = service({ github: () => Promise.reject(new Error("no network")) });
    await round(offline.queue);
    expect(offline.lines).toEqual([expect.stringContaining("no network")]);
    expect(stateOfRun(id)).toBe("queued");
    await round(service().queue);
    expect(stateOfRun(id)).toBe("verified");
  }, 30_000);

  it("a person needs the key where the service can read it", async () => {
    const { text, code } = await project.forge(["queue", "o/r", "9"], "", {
      environment: {
        ...process.env,
        HOME: project.root,
        XDG_CONFIG_HOME: "",
        ANTHROPIC_API_KEY: "k",
      },
    });
    expect(code).toBe(1);
    expect(text).toContain("sees no variable of your terminal");
    expect(journal().runs()).toEqual([]);
  });

  it("runs the tests again after a restart in the middle of them, and no agent", async () => {
    const id = await queued();
    const lease = journal().resume(id);
    lease.enter("cancelled");
    lease.release();
    const one = project.previewed({ "a.txt": "a" });
    // As the service leaves it: nobody is there who works on it.
    one.lease.enter("verifying");
    one.lease.handOver();
    const { queue, lines } = service({}, "process.exit(9)");
    await queue.begin();
    expect(lines[0]).toContain("Forge stopped during the tests");
    expect(stateOfRun(one.execution.run)).toBe("verified");
  }, 30_000);
});
