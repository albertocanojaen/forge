import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../github/api.js";
import { fakeRepo } from "../github/repo.fake.js";
import { configFile, createRepoList } from "../server/repo-list.js";
import { createLocalDesk, type DeskOptions, spentHere } from "./desk.js";
import { openJournal } from "./journal.js";
import { canRun, createProject, now, run } from "./local.fake.js";

const CALLER = "on: issues\njobs:\n  forge:\n    uses: f/forge/.github/workflows/forge.yml@v1\n";
let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject({ "forge.yml": "agent: { max_usd: 0.5 }\n" });
  repos().save({ name: "Shop", repos: ["o/r", "o/s"], parallel: 2 });
});
afterEach(() => project.remove());

const file = () => configFile({ XDG_CONFIG_HOME: join(project.root, "config") });
const repos = () => createRepoList(file());
const journal = () => openJournal({ data: project.data, now });
/** Everything new, as after a restart of Forge. */
function desk(config = "agent: { max_usd: 0.5 }\n", change: Partial<DeskOptions> = {}) {
  const github = fakeRepo({ "forge.yml": config, ".github/workflows/forge.yml": CALLER });
  return createLocalDesk({
    api: createApi({ token: async () => "t", fetch: github.send }),
    ...{ run, data: project.data, repos: repos(), now },
    environment: { XDG_CONFIG_HOME: join(project.root, "config"), HOME: project.root },
    service: { state: async () => ({ installed: true, state: "running", since: "" }) },
    ...change,
  });
}
const checkOf = async (...input: Parameters<typeof desk>) =>
  (await desk(...input).look("o/r")).checks[0];

describe("the desk for local runs", () => {
  it("AC1 of #256 says what a repo needs, and shows no key", async () => {
    const environment = {
      XDG_CONFIG_HOME: join(project.root, "config"),
      ANTHROPIC_API_KEY: "sk-secret",
    };
    const state = await desk("agent: { max_usd: 0.5 }\nreview: true\n", { environment }).look(
      "o/r",
    );
    expect(state).toMatchObject({
      grant: undefined,
      agent: "claude-code",
      needs: 1,
      service: true,
    });
    expect(state.checks.map(({ id }) => id)).toEqual([
      ...["runtime", "isolation", "disk", "agent", "key"],
    ]);
    expect(state.checks[0]).toEqual({ id: "runtime", found: "claude-code can run here" });
    // The service does not see the variables of a terminal.
    expect(state.checks.at(-1)?.problem).toContain("The service needs a key");
    expect(JSON.stringify(state)).not.toContain("sk-secret");
  });

  it("AC1 of #256 names the remedy for another agent, a limit and a repo without Forge", async () => {
    expect(await checkOf("agent: { runtime: copilot }\n")).toMatchObject({
      ...{ id: "runtime", problem: expect.stringContaining('chooses the agent "copilot"') },
    });
    // AC3 of #411
    const no = await checkOf("agent: { runtime: copilot }\nother_agents: [{ runtime: codex }]\n");
    expect(no?.problem).toContain('supports only "claude-code". Allow one of them under');
    desk().allow("o/r", 0.2);
    expect(await checkOf()).toMatchObject({
      ...{ id: "limit", problem: expect.stringContaining("you allowed at most $0.2") },
    });
    const empty = createApi({ token: async () => "t", fetch: fakeRepo({}).send });
    expect(await checkOf("", { api: empty })).toMatchObject({
      problem: expect.stringContaining("Forge is not set up"),
    });
  });

  it("AC1 AC2 of #411 shows the allowed agent that can run here, with its limit", async () => {
    const both = "agent: { runtime: copilot }\nother_agents: [{ max_usd: 2 }]\nreview: true\n";
    const state = await desk(both).look("o/r");
    expect(state).toMatchObject({ agent: "claude-code", needs: 4 });
    expect(state.checks[0]).toEqual({ id: "runtime", found: "claude-code can run here" });
  });

  it("AC2 of #256 keeps the choice after a restart, and starts nothing by itself", async () => {
    desk().allow("o/r", 3);
    expect((await desk().look("o/r")).grant).toEqual({ usd: 3, since: expect.any(String) });
    const text = readFileSync(file(), "utf8");
    expect(text).toContain("max_usd: 3");
    expect(text).not.toContain("autopilot");
    expect(existsSync(join(project.data, "attempts"))).toBe(false);
    expect(() => desk().allow("o/other", 3)).toThrow("not in your list");
    expect(repos().grants()).toHaveLength(1);
  });

  it("AC1 of #256 lists the runs of this repo only, with plain text", () => {
    const one = project.previewed({ "a.txt": "a" });
    one.lease.note("It said \u001b[31mno\u001b[0m.");
    one.lease.release();
    const [found, ...others] = desk().runs("O/R");
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      ...{ run: one.execution.run, issue: 9, title: "Add a cart", state: "candidate" },
      ...{ isLeft: false, attempt: 1, round: 1, cost: "about $0.10", limit: 5 },
      reason: "It said [31mno[0m.",
    });
    expect(Object.keys(found ?? {})).not.toContain("clone");
    expect(desk().runs("o/s")).toEqual([]);
  });

  it("AC6 of #256 counts what local runs cost for the budget of a month", () => {
    const { lease, execution } = project.previewed({ "a.txt": "a" });
    const { spent } = desk();
    expect(spent(["O/r"], execution.run)).toEqual({ usd: 0.1, whole: true });
    expect(spent(["o/r"], execution.run + 1)).toEqual({ usd: 0, whole: true });
    expect(spent(["o/s"], 0)).toEqual({ usd: 0, whole: true });
    lease.spend(undefined);
    expect(spentHere(journal().runs(), ["o/r"], 0)).toEqual({ usd: 0.1, whole: false });
  });
});

describe.skipIf(!canRun)("taking it back", () => {
  it("AC5 of #256 stops work that waits, and keeps a patch that is ready", async () => {
    const ready = project.previewed({ "a.txt": "a" });
    ready.lease.release();
    const waiting = journal().claim({
      ...{ repository: "o/r", runtime: "claude-code", limit: 0.5 },
      workItem: { ...ready.workItem, issue: 10 },
      request: { ...ready.lease.entry().request, by: "service" },
    });
    if (!waiting.acquired) throw new Error("The story is taken.");
    waiting.lease.handOver();
    desk().allow("o/r", 3);
    expect(await desk().forbid("o/r")).toEqual([waiting.lease.run]);
    expect(repos().grants()).toEqual([]);
    expect(journal().state(waiting.lease.run)).toBe("cancelled");
    expect(journal().state(ready.execution.run)).toBe("candidate");
  }, 30_000);
});
