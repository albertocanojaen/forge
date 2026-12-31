import { expect, it } from "vitest";
import { parseConfig } from "../core/config.js";
import { INIT_PATHS } from "../core/init.js";
import { createApi } from "./api.js";
import { readChecks } from "./checks.js";
import { fakeRepo } from "./repo.fake.js";
import { openSettings, openSetup, readSettings, readSetup } from "./setup.js";

const own = { commit: "c".repeat(64), story: "story\n" };
const PACKAGE = {
  "package.json": '{ "scripts": { "test": "vitest run" }, "devDependencies": { "vitest": "5" } }',
  "package-lock.json": "{}",
};
function repo(files: Record<string, string>, answers?: Record<string, unknown>) {
  const { send, writes, sha } = fakeRepo(files, answers);
  const api = createApi({ token: async () => "t", fetch: send });
  return { api, writes, base: { branch: "main", sha } };
}
const all = Object.values(INIT_PATHS);

/** Every write goes to a new branch, and the PR to the default one. */
function expectOnlyNewBranch(writes: { path: string; body: Record<string, unknown> }[]) {
  expect(writes.map(({ path }) => path)).toEqual(["git/trees", "git/commits", "git/refs", "pulls"]);
  const ref = String(writes[2]?.body.ref);
  expect(ref).toMatch(/^refs\/heads\/forge-ui\/(setup|settings)-[0-9a-f]{10}$/);
  expect(writes[3]?.body).toMatchObject({ head: ref.slice(11), base: "main" });
}

it("AC1 shows the files of forge init without a write, and adds them after a yes", async () => {
  const { api, writes, base } = repo(PACKAGE);
  const { files, found } = await readSetup(api, "o/r", own);
  expect(files.map(({ path, state }) => [path, state])).toEqual(all.map((path) => [path, "new"]));
  expect(files[0]?.content).toContain(`forge.yml@${own.commit}`);
  expect(found.join()).toContain("Vitest");
  expect(writes).toEqual([]);

  const pull = await openSetup(api, "o/r", own, { base, paths: all });
  expect(pull).toEqual({ number: 9, url: "https://github.com/o/r/pull/9" });
  expectOnlyNewBranch(writes);
  expect(writes[0]?.body).toMatchObject({
    base_tree: "b".repeat(40),
    tree: files.map(({ path, content }) => ({ path, content, mode: "100644" })),
  });
  expect(writes[1]?.body.parents).toEqual([base.sha]);
});

it("AC1 shows what would change in a file that exists, and leaves out what nobody chose", async () => {
  const { api, writes, base } = repo({
    ...PACKAGE,
    [INIT_PATHS.config]: "version: 1\r\n",
    [INIT_PATHS.story]: "story\r\n",
  });
  const { files } = await readSetup(api, "o/r", own);
  expect(files.map(({ state }) => state)).toEqual(["new", "different", "same"]);
  expect(files[1]?.diff).toContain("+app:");
  const paths = [INIT_PATHS.workflow, INIT_PATHS.story, "package.json"];
  await openSetup(api, "o/r", own, { base, paths });
  expect(writes[0]?.body.tree).toMatchObject([{ path: INIT_PATHS.workflow }]);
  await expect(openSetup(api, "o/r", own, { base, paths: [] })).rejects.toThrow("at least one");
});

it("opens no pull request that replaces a workflow that other repos call", async () => {
  const shared = { [INIT_PATHS.workflow]: "on:\n  workflow_call:\n" };
  const { api, writes, base } = repo({ ...PACKAGE, ...shared });
  await expect(readSetup(api, "o/r", own)).rejects.toThrow("other repos can run it");
  await expect(openSetup(api, "o/r", own, { base, paths: all })).rejects.toThrow("other repos");
  expect(writes).toEqual([]);
});

const MONO = {
  "package.json": '{ "packageManager": "pnpm@9.0.0", "scripts": { "test": "turbo run test" } }',
  "pnpm-lock.yaml": "",
  "pnpm-workspace.yaml": "packages: [apps/*]",
  "apps/api/package.json": '{ "scripts": { "test": "tsx --test src/*.test.ts" } }',
  "apps/web/package.json": '{ "scripts": { "test": "echo no" } }',
};
const pulls = (...names: string[]) => ({ pulls: names.map((ref) => ({ base: { ref } })) });

it("AC1 of #105 finds the tests of each package without a checkout", async () => {
  const { files, found } = await readSetup(repo(MONO).api, "o/r", own);
  expect(found.join()).toContain("in 1 package (apps/api)");
  expect(parseConfig(files[1]?.content).app.junit).toEqual(["apps/api/junit.xml"]);
});

it("AC3 of #105 suggests the busiest branch, and opens the PR to the chosen one", async () => {
  const { api, writes } = repo(MONO, pulls("staging", "main", "staging"));
  const first = await readSetup(api, "o/r", own);
  expect(first).toMatchObject({ work: "main", suggested: "staging", base: { branch: "main" } });
  expect(first.files[1]?.content).not.toContain("base_branch");

  const setup = await readSetup(api, "o/r", own, { work: "staging" });
  expect(setup).toMatchObject({ defaultBranch: "main", base: { branch: "staging" } });
  expect(parseConfig(setup.files[1]?.content).base_branch).toBe("staging");
  expect(setup.todo[0]).toContain("must be on `staging` and on `main`");
  await openSetup(api, "o/r", own, { base: setup.base, paths: all, work: "staging" });
  expect(writes.at(-1)?.body.base).toBe("staging");

  const target = { work: "staging", target: "main" };
  expect((await readSetup(api, "o/r", own, target)).base.branch).toBe("main");
  const wrong = { work: "staging", target: "x" };
  await expect(readSetup(api, "o/r", own, wrong)).rejects.toThrow("Choose one of them");
  await expect(readSetup(api, "o/r", own, { work: "gone" })).rejects.toThrow("no access");
  const even = repo(MONO, pulls("staging", "main"));
  expect((await readSetup(even.api, "o/r", own)).suggested).toBeUndefined();
});

it.each([
  ["no package.json", {}, own, "has no package.json"],
  ["a .github that is a file", { ...PACKAGE, ".github": "x" }, own, "not a folder"],
  ["a Forge without a commit", PACKAGE, { ...own, commit: "" }, "Install a release"],
])("AC1 says what to do for %s", async (_name, files, forge, text) => {
  await expect(readSetup(repo(files).api, "o/r", forge)).rejects.toThrow(text);
});

it("AC2 opens a PR with the new settings, and shows the change in it", async () => {
  const { api, writes } = repo({ [INIT_PATHS.config]: "# ours\nagent:\n  max_usd: 2\n" });
  const { base, values, exists } = await readSettings(api, "o/r");
  expect([exists, values.agent]).toEqual([true, expect.objectContaining({ max_usd: 2 })]);
  await expect(openSettings(api, "o/r", { base, values })).rejects.toThrow("Change one first");
  const bad = { ...values, agent: { ...values.agent, max_usd: -1 } };
  await expect(openSettings(api, "o/r", { base, values: bad })).rejects.toThrow("agent.max_usd");
  expect(writes).toEqual([]);

  const good = { agent: { ...values.agent, max_usd: 4 }, app: { ...values.app, test: "a ``` b" } };
  await openSettings(api, "o/r", { base, values: good });
  expectOnlyNewBranch(writes);
  const [file] = (writes[0]?.body.tree ?? []) as { content: string }[];
  expect(file?.content).toContain("# ours\nagent:\n  max_usd: 4\n");
  expect(parseConfig(file?.content)).toMatchObject(good);
  expect(writes[3]?.body.body).toContain("````diff\n-  max_usd: 2\n+  max_usd: 4\n");
});

it("AC6 of #252 turns the choice on with a PR, and only for a Forge that knows the line", async () => {
  const uses = `    uses: x/forge/.github/workflows/forge.yml@${own.commit}\n`;
  const files = { [INIT_PATHS.config]: "agent: { max_usd: 2 }\n", [INIT_PATHS.workflow]: uses };
  const forgedev = { choice: "automatic", trials: false } as const;
  const old = repo(files);
  const { base, values } = await readSettings(old.api, "o/r");
  expect(values.forgedev).toEqual({ choice: "me", trials: false });
  await expect(
    openSettings(old.api, "o/r", { base, values: { ...values, forgedev } }),
  ).rejects.toThrow("does not know these settings");
  expect(old.writes).toEqual([]);

  const { api, writes } = repo({ ...files, "src/core/trial.ts": "" });
  await openSettings(api, "o/r", { base, values: { ...values, forgedev } });
  const [file] = (writes[0]?.body.tree ?? []) as { content: string }[];
  expect(parseConfig(file?.content).forgedev).toEqual(forgedev);
  expect(file?.content).not.toContain("trials");
});

it("AC2 AC6 of #404 adds other agents with a PR, and only for a Forge that knows them", async () => {
  const uses = `    uses: x/forge/.github/workflows/forge.yml@${own.commit}\n`;
  const files = { [INIT_PATHS.config]: "agent: { max_usd: 2 }\n", [INIT_PATHS.workflow]: uses };
  const other_agents = [parseConfig("agent: { runtime: codex }").agent];
  const old = repo(files);
  const { base, values } = await readSettings(old.api, "o/r");
  expect(values.other_agents).toEqual([]);
  await expect(
    openSettings(old.api, "o/r", { base, values: { ...values, other_agents } }),
  ).rejects.toThrow("does not know other agents, so every run would stop. Update the commit");
  expect(old.writes).toEqual([]);

  const { api, writes } = repo({ ...files, "src/core/other-agents.ts": "" });
  await openSettings(api, "o/r", { base, values: { ...values, other_agents } });
  const [file] = (writes[0]?.body.tree ?? []) as { content: string }[];
  expect(parseConfig(file?.content).other_agents).toEqual(other_agents);
});

const staging = "5".repeat(40);
const inStaging = (text: string) => ({
  "git/ref/heads/staging": { object: { sha: staging } },
  [`git/commits/${staging}`]: { tree: { sha: "b".repeat(40) } },
  [`contents/forge.yml?ref=${staging}`]: {
    type: "file",
    encoding: "base64",
    content: Buffer.from(text).toString("base64"),
  },
});

it("AC1 AC2 of #96 reads and changes the settings of the base branch", async () => {
  const files = { [INIT_PATHS.config]: "base_branch: staging\nagent: { max_usd: 2 }\n" };
  const { api, writes } = repo(files, inStaging("agent: { max_usd: 7 }\n"));
  const { base, values } = await readSettings(api, "o/r");
  expect(base).toEqual({ branch: "staging", sha: staging });
  expect(values.agent).toMatchObject({ max_usd: 7 });
  const more = { ...values, agent: { ...values.agent, max_usd: 8 } };
  await openSettings(api, "o/r", { base, values: more });
  expect(writes.at(-1)?.body.base).toBe("staging");
  expect(JSON.stringify(writes[0]?.body)).toContain("max_usd: 8");
});

it("AC3 of #96 says what is wrong with the base branch", async () => {
  const gone = repo({ [INIT_PATHS.config]: "base_branch: gone" });
  await expect(readSettings(gone.api, "o/r")).rejects.toThrow(
    "The branch `gone` of `base_branch` in `forge.yml` does not exist. Create it",
  );
  const empty = repo(
    { [INIT_PATHS.config]: "base_branch: staging" },
    { ...inStaging(""), [`contents/forge.yml?ref=${staging}`]: 404 },
  );
  await expect(readSettings(empty.api, "o/r")).rejects.toThrow("has no `forge.yml`");
});

it("AC4 of #96 stays on the default branch without another base branch", async () => {
  for (const text of ["agent: { max_usd: 2 }", "base_branch: main"]) {
    const { api } = repo({ [INIT_PATHS.config]: text }, inStaging("agent: { max_usd: 7 }"));
    expect((await readSettings(api, "o/r")).base.branch).toBe("main");
  }
  expect(await readSettings(repo({}).api, "o/r")).toMatchObject({ exists: false });
});

it("AC2 says it when the login may not write, and where the change is when the PR fails", async () => {
  const yes = { paths: all };
  const locked = repo(PACKAGE, { "POST git/refs": 404 });
  await expect(openSetup(locked.api, "o/r", own, { ...yes, base: locked.base })).rejects.toThrow(
    "gh auth refresh -s repo,workflow",
  );
  const late = repo(PACKAGE, { "POST pulls": 422 });
  await expect(openSetup(late.api, "o/r", own, { ...yes, base: late.base })).rejects.toThrow(
    /is on the branch `forge-ui\/setup-/,
  );
});

const USES = "jobs:\n  forge:\n    uses: x/forge/.github/workflows/forge.yml@abc\n";
const ready = {
  "actions/secrets": { secrets: [{ name: "ANTHROPIC_API_KEY", value: "sk-secret" }] },
  "actions/permissions/workflow": { can_approve_pull_request_reviews: true },
  "actions/permissions": { enabled: true, allowed_actions: "all" },
  "labels/forge:ready": { name: "forge:ready" },
  "labels/forge:blocked": { name: "forge:blocked" },
};
const states = async (files: Record<string, string>, answers: Record<string, unknown>) => {
  const { api, writes } = repo(files, answers);
  const checks = await readChecks(api, "o/r");
  expect(writes).toEqual([]);
  // Also when GitHub would send one.
  expect(JSON.stringify(checks)).not.toContain("sk-secret");
  // The others are for a person to read.
  return checks.slice(0, 6).map(({ state }) => state);
};

it("AC3 says what is there, what is missing and what it may not see", async () => {
  const workflow = { ".github/workflows/any.yml": USES };
  const ok = Array(6).fill("ok");
  expect(await states(workflow, ready)).toEqual(ok);
  const nothing = {
    "actions/secrets": { secrets: [{ name: "OTHER" }] },
    "actions/permissions/workflow": { can_approve_pull_request_reviews: false },
    "actions/permissions": { enabled: false },
  };
  expect(await states({ "a.txt": "x" }, nothing)).toEqual(Array(6).fill("missing"));
  // The key of the other agent does not count.
  const copilot = { ...workflow, "forge.yml": "agent: { runtime: copilot }\n" };
  expect(await states(copilot, ready)).toEqual(["ok", "missing", ...Array(4).fill("ok")]);
  const hidden = {
    ...ready,
    "actions/secrets": 403,
    "actions/permissions/workflow": 403,
    "actions/permissions": 404,
  };
  expect(await states(workflow, hidden)).toEqual(["ok", ...Array(3).fill("unknown"), "ok", "ok"]);
});

it("AC3 looks at the secrets of the organization, and at the actions that may run", async () => {
  const workflow = { ".github/workflows/any.yml": USES };
  const organization = {
    ...ready,
    "": { default_branch: "main", owner: { type: "Organization" } },
    "actions/secrets": { secrets: [] },
    "actions/organization-secrets": ready["actions/secrets"],
    "actions/permissions": { enabled: true, allowed_actions: "selected" },
  };
  const selected = (...patterns_allowed: string[]) => ({
    ...organization,
    "actions/permissions/selected-actions": { github_owned_allowed: true, patterns_allowed },
  });
  expect(await states(workflow, selected("albertocanojaen/forge/*"))).toEqual(Array(6).fill("ok"));
  expect((await states(workflow, selected("other/*")))[3]).toBe("missing");
});

it("AC1 AC2 of #352 keeps the settings and updates the restrictions", async () => {
  const check = "uses: albertocanojaen/forge/.github/workflows/check.yml@";
  const { api } = repo({
    "package.json": "{}",
    [INIT_PATHS.config]: "# ours\r\nagent: { max_usd: 1 }\r\napp: { test: npm run own }\r\n",
    ".github/workflows/restrictions.yml": `${check}${"b".repeat(64)}\n`,
  });
  const { files, app } = await readSetup(api, "o/r", own);
  expect(app.test).toBe("npm run own");
  expect(files.find(({ path }) => path === INIT_PATHS.config)?.state).toBe("same");
  expect(files.at(-1)?.content).toBe(`${check}${own.commit}\n`);
});
