import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import { type Owner, openJournal, remainingOf, StaleLease } from "./journal.js";
import { agentEnds, canRun, createProject, now, run, until } from "./local.fake.js";
import { cancelRun, cleanUp, KEPT_DAYS, reconcile } from "./recovery.js";
import { runInWorker } from "./run-worker.js";
import { liveWorkers } from "./worker.js";

const files = {
  "forge.yml":
    "agent: { max_usd: 0.5 }\napp: { install: 'true', test: node tests.cjs, junit: j.xml }\n",
  "tests.cjs": "setInterval(() => {}, 9);",
};
let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject(files);
});
afterEach(() => project.remove());

const HANGS =
  'require("node:child_process").spawn("sleep", ["99"], { detached: true }); setInterval(() => {}, 9);';
const journal = () => openJournal({ data: project.data, now });
const newest = () => journal().runs()[0];
const workersOf = async (id = newest()?.execution.run) =>
  (await liveWorkers(run)).filter((name) => name.startsWith(`${id}-`));
/** The same files, for a process that sees all others as gone, as after a restart. */
const afterRestart = () => {
  const owner: Owner = { boot: "next", pid: 1, started: "1" };
  return openJournal({ data: project.data, now, owner, isAlive: ({ boot }) => boot === "next" });
};

describe.skipIf(!canRun)("AC1 of #240", () => {
  it("AC1 of #240 a cancel from another terminal stops the agent, and its result is late", async () => {
    await project.forge(["allow", "o/r"]);
    const working = project.forge(["preview", "o/r", "9"], HANGS);
    await until(async () => (await workersOf()).length === 1);
    const id = String(newest()?.execution.run);
    const { code, text } = await project.forge(["cancel", id]);
    expect([code, text]).toEqual([0, expect.stringContaining("cancelled, $0.00 or more of $0.5")]);
    expect(await workersOf()).toEqual([]);
    const late = await working;
    expect(late).toMatchObject({ code: 1, text: expect.stringContaining("came too late") });
    expect(newest()?.execution.events.map(({ to }) => to)).toEqual(["implementing", "cancelled"]);
    // The story is free again.
    const next = await project.forge(["preview", "o/r", "9"], "process.exit(1)");
    expect(next.text).toContain("The agent works in run");
    expect((await project.forge(["cancel", id])).text).toContain("cancelled");
  }, 30_000);

  it("AC1 of #240 a cancel during the tests stops them, and they give no proof", async () => {
    const one = project.previewed({ "a.txt": "a" });
    one.lease.release();
    const id = one.execution.run;
    const testing = project.forge(["verify", String(id)]);
    await until(async () => (await workersOf(id)).some((name) => name.endsWith("v2")));
    await cancelRun({ run, journal: journal(), id });
    expect(await workersOf(id)).toEqual([]);
    expect((await testing).text).toContain("came too late");
    expect(journal().state(id)).toBe("cancelled");
    expect(existsSync(join(one.workspace.results, "verify-1/evidence.json"))).toBe(false);
  }, 30_000);

  it("AC1 of #240 a run that takes too long leaves no process, also none that hides", async () => {
    const mark = `forge-mark-${process.pid}`;
    const hides = `setsid sh -c 'exec -a ${mark} sleep 99' & sleep 99`;
    const exit = await runInWorker({
      ...{ run, environment: process.env, data: project.data, id: `${process.pid}-slow` },
      job: {
        ...{ command: "bash", args: ["-c", hides], env: {}, input: "" },
        ...{ timeoutMs: 500, graceMs: 100 },
      },
    });
    expect(exit.timedOut).toBe(true);
    expect(await workersOf(process.pid)).toEqual([]);
    expect(spawnSync("pgrep", ["-f", mark], { encoding: "utf8" }).stdout).toBe("");
  }, 30_000);
});

describe("AC2 of #240", () => {
  const begin = () => {
    const claimed = journal().claim({
      ...{ repository: "o/r", runtime: "claude-code", limit: 5 },
      workItem: project.candidate({ "a.txt": "a" }).workItem,
      request: {
        clone: project.repo,
        baseBranch: "main",
        textDigest: "x",
        head: null,
        by: "service",
      },
    });
    if (!claimed.acquired) throw new Error("The story is taken.");
    return claimed.lease;
  };

  it("AC2 of #240 an agent that was working waits for a person, and the money is unknown", async () => {
    const lease = begin();
    lease.enter("implementing");
    const after = afterRestart();
    const [entry] = await reconcile({ run, journal: after });
    expect(entry && [stateOf(entry.execution), remainingOf(entry)]).toEqual([
      ...["interrupted", undefined],
    ]);
    expect(entry?.reason).toContain(`forge local retry ${lease.run}`);
    // Neither the next look nor a new start of the story pays again.
    expect(await reconcile({ run, journal: afterRestart() })).toEqual([]);
    const again = after.claim({
      ...{ repository: "o/r", runtime: "claude-code", limit: 5 },
      workItem: project.candidate({ "a.txt": "a" }).workItem,
      request: {
        clone: project.repo,
        baseBranch: "main",
        textDigest: "x",
        head: null,
        by: "command",
      },
    });
    expect(again).toEqual({ acquired: false, run: lease.run });
    expect(() => lease.enter("candidate")).toThrow(StaleLease);
  }, 20_000);

  it("AC2 of #240 tests can run again, a queued run stays, and a live one is left alone", async () => {
    const lease = begin();
    expect(await reconcile({ run, journal: afterRestart() })).toEqual([]);
    expect(await reconcile({ run, journal: journal() })).toEqual([]);
    lease.enter("implementing");
    lease.spend(0.3);
    lease.enter("candidate");
    lease.enter("verifying");
    const [entry] = await reconcile({ run, journal: afterRestart() });
    expect(entry && [stateOf(entry.execution), remainingOf(entry)]).toEqual(["candidate", 4.7]);
  }, 20_000);

  it.skipIf(!canRun)(
    "AC2 of #240 only a yes to the cost starts the agent again",
    async () => {
      await project.forge(["allow", "o/r"]);
      const agent = `require("node:fs").writeFileSync("a.txt", "a"); ${agentEnds()}`;
      const working = project.forge(["preview", "o/r", "9"], HANGS);
      await until(async () => (await workersOf()).length === 1);
      const id = newest()?.execution.run ?? 0;
      // WSL stops: the worker goes, and nobody writes anything down.
      await reconcile({ run, journal: afterRestart() });
      expect((await working).code).toBe(1);
      expect(await workersOf(id)).toEqual([]);

      const asked: string[] = [];
      const no = await project.forge(["retry", String(id)], agent, {
        ask: async (question) => {
          asked.push(question);
          return false;
        },
      });
      expect(asked).toEqual([
        "The first try may have cost up to $0.5. Pay for another one, for at most $0.5 more?",
      ]);
      expect(no.code).toBe(1);
      expect(newest()?.execution).toMatchObject({ attempt: 1 });
      expect((await project.forge(["retry", String(id)], agent)).code).toBe(0);
      expect(newest()).toMatchObject({
        execution: { run: id, attempt: 2 },
        budget: { spent: 0.12, whole: false },
      });
      expect((await project.forge(["retry", String(id)], agent)).text).toContain('is "candidate"');
    },
    30_000,
  );
});

it("AC3 of #240 deletes only old files of its own runs, and twice is the same as once", () => {
  const day = 86_400_000;
  const claim = (issue: number, at: number) => {
    const one = openJournal({ data: project.data, now: () => at });
    const claimed = one.claim({
      ...{ repository: "o/r", runtime: "claude-code", limit: 5 },
      workItem: { ...project.candidate({ "a.txt": String(issue) }).workItem, issue },
      request: {
        clone: project.repo,
        baseBranch: "main",
        textDigest: "x",
        head: null,
        by: "command",
      },
    });
    if (!claimed.acquired) throw new Error("The story is taken.");
    const { lease } = claimed;
    lease.enter("implementing");
    const folder = join(project.data, "attempts", `${lease.run}-1`);
    mkdirSync(join(folder, "results"), { recursive: true });
    writeFileSync(join(folder, "results/changes.patch"), "x");
    return { lease, folder };
  };
  const today = 100 * day;
  const [old, active, fresh] = [claim(1, 1), claim(2, 2), claim(3, today - day)];
  for (const { lease } of [old, fresh]) {
    lease.enter("failed");
    lease.release();
  }
  // Not of the journal, or not even a run.
  const strange = ["5-1", "notes", `${old.lease.run}-9`].map((name) =>
    join(project.data, "attempts", name),
  );
  for (const folder of strange) mkdirSync(folder);
  const before = project.attempts();
  const clean = () => cleanUp({ data: project.data, journal: journal(), now: today });
  expect(clean()).toEqual([old.lease.run]);
  const left = before.filter((name) => name !== `${old.lease.run}-1`);
  expect(project.attempts()).toEqual(left);
  expect(clean()).toEqual([]);
  expect(project.attempts()).toEqual(left);
  expect([active.folder, fresh.folder, ...strange].every((one) => existsSync(one))).toBe(true);
  // What it cost stays.
  expect(journal().read(old.lease.run)?.execution.events).toHaveLength(2);
  expect(KEPT_DAYS).toBeGreaterThan(1);
});
