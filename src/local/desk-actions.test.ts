import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApi, NoDraftsError } from "../github/api.js";
import { fakeRepo } from "../github/repo.fake.js";
import { createStarter, digestOf } from "../github/starter.js";
import { configFile, createRepoList } from "../server/repo-list.js";
import type { AdmissionGitHub } from "./admission.js";
import { createLocalDesk, type DeskOptions } from "./desk.js";
import { type Owner, openJournal } from "./journal.js";
import { agentEnds, canRun, createProject, now, round, run } from "./local.fake.js";
import type { PublishApi, PullRequest } from "./publish.js";
import { createQueue } from "./queue.js";
import { sourceOf } from "./source.js";

const tests = `require("node:fs").writeFileSync("j.xml", '<testsuite><testcase name="AC1 x"/></testsuite>');`;
const files = {
  "forge.yml":
    "agent: { max_usd: 0.5 }\napp: { install: 'true', test: node tests.cjs, junit: j.xml }\n",
  "tests.cjs": tests,
};
const WORKS = `require("node:fs").writeFileSync("a.txt", "a"); ${agentEnds()}`;
let project: ReturnType<typeof createProject>;
/** The label starts the story in CI, and this is its run there. */
let inCi: "in_progress" | "completed" | undefined;
let pulls: PullRequest[];
let drafts: boolean;

const config = () => join(project.root, "config");
const environment = () => ({ PATH: process.env.PATH, XDG_CONFIG_HOME: config() });
const repos = () => createRepoList(configFile({ XDG_CONFIG_HOME: config() }));
const journal = () => openJournal({ data: project.data, now });
const remote = () => join(project.root, "remote.git");

beforeEach(() => {
  project = createProject(files);
  project.git("clone", "--quiet", "--bare", project.repo, remote());
  [inCi, pulls, drafts, writes] = [undefined, [], true, []];
  mkdirSync(join(config(), "forge"), { recursive: true });
  writeFileSync(join(config(), "forge/anthropic-key"), "sk-of-the-service", { mode: 0o600 });
  repos().save({ name: "Shop", repos: ["o/r", "o/s"], parallel: 2 });
  desk().allow("o/r", 5);
});
afterEach(() => project.remove());

/** What the desk and the service wrote to GitHub. */
let writes: string[];
const send: typeof fetch = async (address, init) => {
  if (init?.method === "POST" && !String(address).endsWith("/graphql"))
    writes.push(String(address));
  const at = "2026-01-02T00:00:00Z";
  if (String(address).includes("/actions/runs")) {
    const one = {
      ...{ html_url: "https://github.com/o/r/actions/runs/7", display_title: "Add a cart" },
      ...{ path: ".github/workflows/forge.yml", status: inCi, conclusion: null, created_at: at },
    };
    return Response.json({ workflow_runs: inCi ? [one] : [] });
  }
  if (JSON.parse(String(init?.body)).query.includes("pullRequests(")) {
    return Response.json({ data: { repository: { i9: { nodes: [] } } } });
  }
  const issue = {
    ...{ number: 9, title: "Add a cart", url: "https://github.com/o/r/issues/9", state: "OPEN" },
    ...{ createdAt: "2026-01-01T00:00:00Z", labels: { nodes: [{ name: "forge:ready" }] } },
    comments: { nodes: [] },
  };
  return Response.json({ data: { repository: { issues: { nodes: inCi ? [issue] : [] } } } });
};
const publishing: PublishApi = {
  pullRequests: async () => pulls,
  async createPullRequest({ base, body, draft }) {
    if (draft && !drafts) throw new NoDraftsError();
    const git = ["--git-dir", remote(), "rev-parse", "forge/issue-9"];
    const head = execFileSync("git", git, { encoding: "utf8" }).trim();
    pulls.unshift({ number: 40, base, body, open: true, head });
    return 40;
  },
  comments: async () => [],
  comment: async () => {},
  isRunning: async () => false,
  canVerify: async () => false,
  startVerification: async () => {},
  verifications: async () => [],
};
/** Everything new, as after a restart of Forge. */
function desk(answers: Partial<AdmissionGitHub> = {}, change: Partial<DeskOptions> = {}) {
  return createLocalDesk({
    api: createApi({ token: async () => "t", fetch: send }),
    ...{ run, data: project.data, repos: repos(), now, environment: environment() },
    service: { state: async () => ({ installed: true, state: "running", since: "" }) },
    token: async () => "secret-token",
    github: async () => ({ ...project.gitHub().answers, ...answers }),
    urlOf: () => `file://${remote()}`,
    publisher: async () => ({ api: publishing, url: `file://${remote()}`, token: "secret-token" }),
    wait: async () => {},
    ...change,
  });
}
const seen = async () => {
  const { title, body } = await project.gitHub().answers.issue(9);
  return { text: digestOf(title, body) };
};
/** What a person saw: the text of the issue, and the plan. */
const see = async () => ({ ...(await seen()), plan: (await desk().plan("o/r", 9)).digest });
const start = async () => (await desk().start("o/r", 9, await see())).run;
/** The service, with a script of Node as the agent. */
function service() {
  const program = join(project.root, "service-agent");
  writeFileSync(program, `#!/usr/bin/env node\n${WORKS}`, { mode: 0o755 });
  return createQueue({
    ...{ run, data: project.data, grants: () => repos().grants(), agent: { program }, now },
    ...{ environment: environment(), log: () => {} },
    github: async () => project.gitHub().github,
  });
}

describe.skipIf(!canRun)("a start from the page", () => {
  it("AC4 of #256 needs no clone of the person", async () => {
    const plan = await desk().plan("o/r", 9);
    expect(plan).toMatchObject({
      ...{ issue: 9, title: "Add a cart", criteria: ["AC1"], base: "main", sha: project.baseSha },
      ...{ limit: 0.5, commands: ["true", "node tests.cjs"], isReviewed: false },
      agent: { runtime: "claude-code" },
    });
    expect(journal().runs()).toEqual([]);
    const source = sourceOf(project.data, "o/r");
    expect(existsSync(join(source, ".git"))).toBe(true);
  });

  it("AC1 AC3 of #256 the service builds exactly what the person saw", async () => {
    const id = await start();
    expect(desk().runs("o/r")).toMatchObject([{ run: id, state: "queued", isLeft: false }]);
    expect(journal().read(id)?.request).toMatchObject({
      ...{ by: "service", clone: sourceOf(project.data, "o/r") },
    });
    await round(service());
    expect(desk().runs("o/r")).toMatchObject([{ state: "verified", cost: "about $0.12" }]);
  }, 30_000);

  it("AC3 of #256 starts nothing when the story is another one now", async () => {
    const saw = await see();
    const body = "## Acceptance criteria\n\n- AC1: It sends all keys.";
    const issue = async () => ({ open: true, title: "Add a cart", body });
    await expect(desk({ issue }).start("o/r", 9, saw)).rejects.toThrow("changed after you read");
    for (const other of [{ text: "0".repeat(64) }, { plan: "0".repeat(64) }]) {
      const old = desk().start("o/r", 9, { ...saw, ...other });
      await expect(old).rejects.toThrow("nothing started");
    }
    expect(journal().runs()).toEqual([]);
  });

  it("AC3 of #256 says no without the grant, the service or a free story", async () => {
    const saw = await see();
    const stopped = { state: async () => ({ installed: true, state: "stopped" as const }) };
    await expect(
      desk({}, { service: stopped as DeskOptions["service"] }).start("o/r", 9, saw),
    ).rejects.toThrow("The service of Forge does not run");
    inCi = "in_progress";
    await expect(desk().start("o/r", 9, saw)).rejects.toThrow("A run in CI works on #9");
    inCi = undefined;
    await desk().forbid("o/r");
    await expect(desk().start("o/r", 9, saw)).rejects.toThrow("did not allow local runs");
    await expect(desk().plan("o/other", 9)).rejects.toThrow("not in your list");
    expect(journal().runs()).toEqual([]);
  });

  it("AC3 of #256 two starts of a story make one run", async () => {
    const saw = await see();
    const both = [desk().start("o/r", 9, saw), desk().start("o/r", 9, saw)];
    const done = await Promise.allSettled(both);
    expect(done.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(journal().runs()).toHaveLength(1);
  });

  it("AC3 of #256 cancels a run of this repo, and none of another", async () => {
    const id = await start();
    await expect(desk().cancel("o/s", id)).rejects.toThrow(`o/s has no run ${id}`);
    await expect(desk().retry("o/s", id)).rejects.toThrow("has no run");
    await expect(desk().publish("o/s", id, { patch: "0".repeat(64) })).rejects.toThrow("no run");
    expect(journal().state(id)).toBe("queued");
    await desk().cancel("O/R", id);
    expect(journal().state(id)).toBe("cancelled");
    await expect(desk().cancel("o/r", id)).rejects.toThrow("nothing to stop");
    await expect(desk().retry("o/r", id)).rejects.toThrow("Start the story again");
  });

  it("AC3 of #259 back to CI stops what waits here, and sends no story there", async () => {
    const id = await start();
    expect(await desk().forbid("o/r")).toEqual([id]);
    await round(service());
    await round(service());
    expect(desk().runs("o/r")).toMatchObject([{ run: id, state: "cancelled", attempt: 1 }]);
    expect(project.attempts()).toEqual([]);
    expect(writes).toEqual([]);
    // In CI it starts as always, with the label, and only because a person does it.
    const { text } = await seen();
    const files = {
      "forge.yml": "agent: { max_usd: 0.5 }\n",
      ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
    };
    const { title, body } = await project.gitHub().answers.issue(9);
    const github = fakeRepo(files, {
      "issues/9": { state: "open", title, body, labels: [] },
      "actions/runs": { workflow_runs: [] },
    });
    const fetch: typeof send = (address, init) =>
      String(init?.body).includes("issues(") ? send(address, init) : github.send(address, init);
    const starter = createStarter({ api: createApi({ token: async () => "t", fetch }) });
    const group = () => ({ repos: ["o/r"], parallel: 1 });
    const [result] = await starter.start([{ repo: "o/r", number: 9, digest: text }], group);
    expect(result).toEqual({ repo: "o/r", number: 9 });
    expect(github.writes).toEqual([{ path: "issues/9/labels", body: { labels: ["forge:ready"] } }]);
  }, 30_000);

  it("AC3 of #256 a run that lost its process goes on only when a person says so", async () => {
    const id = await start();
    // Another start of the computer.
    const gone: Owner = { boot: "before", pid: 1, started: "1" };
    const old = openJournal({ data: project.data, now, owner: gone, isAlive: () => true });
    old.resume(id, { force: true }).enter("implementing");
    expect(desk().runs("o/r")).toMatchObject([{ state: "implementing", isLeft: true }]);
    await desk().retry("o/r", id);
    expect(desk().runs("o/r")).toMatchObject([{ state: "queued", attempt: 2 }]);
    await round(service());
    expect(journal().state(id)).toBe("verified");
  }, 30_000);
});

describe("publishing from the page", () => {
  it("AC3 of #256 sends only the patch that the person read", async () => {
    const one = project.verified({ "a.txt": "a" });
    const id = one.execution.run;
    const patch = one.loaded.candidate.patch.sha256;
    await expect(desk().publish("o/r", id, { patch: "0".repeat(64) })).rejects.toThrow(
      "not the one that you read",
    );
    expect(pulls).toEqual([]);
    expect(await desk().publish("o/r", id, { patch })).toMatchObject({ pull: 40 });
    expect(journal().state(id)).toBe("published");
    // The same click again.
    expect(await desk().publish("o/r", id, { patch })).toMatchObject({ pull: 40 });
    expect(pulls).toHaveLength(1);
  });

  it("AC3 of #256 opens a normal pull request only after a yes", async () => {
    drafts = false;
    const one = project.verified({ "a.txt": "a" });
    const patch = one.loaded.candidate.patch.sha256;
    const id = one.execution.run;
    expect(await desk().publish("o/r", id, { patch })).toEqual({ normal: true });
    expect(pulls).toEqual([]);
    const { answers } = project.gitHub();
    const branchTip = async (branch: string) => {
      if (branch === "main") return project.baseSha;
      const git = ["--git-dir", remote(), "rev-parse", "forge/issue-9"];
      return execFileSync("git", git, { encoding: "utf8" }).trim();
    };
    drafts = true;
    const again = desk({ ...answers, branchTip });
    expect(await again.publish("o/r", id, { patch, normal: true })).toMatchObject({ pull: 40 });
  });

  it("AC3 of #256 publishes no patch without tests", async () => {
    const one = project.previewed({ "a.txt": "a" });
    one.lease.release();
    const patch = one.loaded.candidate.patch.sha256;
    await expect(desk().publish("o/r", one.execution.run, { patch })).rejects.toThrow(
      'is "candidate". Only a run whose tests ran',
    );
  });
});

describe("one run on the page", () => {
  it("AC1 of #258 has its stages, its patch and its proof again after a restart", async () => {
    const one = project.verified({ "a.txt": "a\n++b\n", "tests.cjs": null, "with space.txt": "x" });
    const id = one.execution.run;
    const { sha256 } = one.loaded.candidate.patch;
    const detail = desk().detail("o/r", id);
    expect(desk().detail("O/R", id)).toEqual({
      ...detail,
      steps: expect.any(Array),
    });
    expect(detail).toMatchObject({
      ...{ run: id, issue: 9, attempt: 1, state: "verified", baseSha: project.baseSha },
      can: { cancel: true, retry: false, publish: true },
      patch: {
        sha256,
        changed: {
          more: false,
          files: [
            { path: "a.txt", status: "added", added: 2, removed: 0 },
            { path: "tests.cjs", status: "removed", added: 0, removed: 1 },
            { path: "with space.txt", status: "added", added: 1 },
          ],
        },
      },
      proof: { criteria: [{ id: "AC1", status: "proven" }], missing: [], verdicts: [] },
    });
    expect(detail.patch?.changed.files[0]?.diff).toContain("+++b");
    expect(detail.steps.map(({ name, state }) => [name, state])).toEqual([
      ["Wait for the service", "done"],
      ["Write the code", "done"],
      ["Run the tests", "done"],
    ]);
    expect(JSON.stringify(detail)).not.toContain(project.root);
    expect(() => desk().detail("o/s", id)).toThrow("has no run");
    await desk().publish("o/r", id, { patch: sha256 });
    const after = desk().detail("o/r", id);
    expect(after).toMatchObject({ state: "published", pull: 40 });
    expect(after.can).toEqual({ cancel: false, retry: false, publish: false });
  });

  it("AC3 of #258 shows no patch and no proof when somebody changed the files", () => {
    const one = project.verified({ "a.txt": "a" });
    writeFileSync(join(one.workspace.results, "changes.patch"), "another");
    const detail = desk().detail("o/r", one.execution.run);
    expect([detail.patch, detail.proof, detail.can.publish]).toEqual([undefined, undefined, false]);
  });
});
