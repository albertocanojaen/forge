import { expect, it } from "vitest";
import { parseConfig } from "../core/config.js";
import { fakeCatalog } from "../core/harness.fake.js";
import { createApi } from "./api.js";
import { readChecks } from "./checks.js";
import { fixCheck } from "./more-checks.js";
import { fakeRepo } from "./repo.fake.js";

const NODE = "--test-reporter=junit --test-reporter-destination=junit.xml";
const files = {
  ".github/workflows/ci.yml": "on:\n  pull_request:\n",
  "forge.yml": `app:\n  test: NODE_OPTIONS="${NODE}" pnpm test\n  junit: [apps/api/junit.xml]\n`,
  "package.json": '{ "engines": { "node": "^22" } }',
  "pnpm-workspace.yaml": "packages: [apps/*]",
  "apps/api/package.json": '{ "scripts": { "test": "node --test" } }',
  "apps/web/package.json": '{ "scripts": { "test": "node --test" } }',
};
const person = (login: string, push = true) => ({ login, permissions: { push } });
const pull = (type = "User", created_at = "2026-01-02T00:00:00Z") => [
  { created_at, user: { type } },
];
const answers = {
  "": { default_branch: "main", owner: { type: "User", login: "ann" }, private: true },
  "actions/runs": { workflow_runs: [] },
  "actions/workflows": {
    workflows: [{ path: ".github/workflows/ci.yml", created_at: "2026-01-01T00:00:00Z" }],
  },
  collaborators: [person("ann"), person("bob"), person("eve", false)],
  pulls: pull(),
};

function setUp(change: Record<string, unknown> = {}, plan = "free", all = files) {
  const { send, writes } = fakeRepo(all, { ...answers, ...change });
  const puts: unknown[] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      if (String(address).endsWith("/user")) {
        return Response.json({ login: "ann", plan: { name: plan } });
      }
      if (init?.method !== "PUT") return send(address, init);
      puts.push([String(address).split("/o/r/")[1], JSON.parse(String(init.body))]);
      return new Response(null, { status: 204 });
    },
  });
  const read = async () => (await readChecks(api, "o/r")).slice(6);
  return { api, puts, read, writes };
}
const starting = (text: string) => expect.stringMatching(new RegExp(`^${text}`));

it("says what a person would only find out after the first run", async () => {
  const { read, writes } = setUp();
  expect((await read()).map(({ name, state }) => [state, name])).toEqual([
    ["missing", starting("GitHub Actions has never run")],
    ["missing", starting("`app.junit` in `forge.yml` does not name `apps/web/junit.xml`")],
    ["look", starting("`package.json` wants Node `\\^22`")],
    ["look", starting("GitHub Free has no draft")],
    ["look", "2 people can change every issue"],
  ]);
  expect(writes).toEqual([]);
});

it("finds nothing in a repo that is right", async () => {
  const good = {
    "actions/runs": { workflow_runs: [{}] },
    collaborators: [person("ann")],
  };
  const right = {
    ...files,
    "forge.yml": files["forge.yml"].replace("api", "*"),
    "package.json": "{}",
  };
  const checks = await setUp(good, "pro", right).read();
  expect(checks.map(({ state }) => state)).toEqual(Array(5).fill("ok"));
});

it.each([
  ["a pull request of a bot", { pulls: pull("Bot") }],
  ["a pull request from before the workflow", { pulls: pull("User", "2025-01-01T00:00:00Z") }],
  ["no pull request", { pulls: [] }],
  ["a login that may not look", { "actions/runs": 403 }],
])("does not say that Actions is broken with %s", async (_name, change) => {
  expect((await setUp(change).read()).some(({ area }) => area === "Actions")).toBe(false);
});

it("creates the labels, and changes only one setting of Actions", async () => {
  const { api, puts, writes } = setUp({
    labels: [{ name: "forge:ready" }],
    "actions/permissions/workflow": { default_workflow_permissions: "write" },
  });
  await fixCheck(api, "o/r", "labels");
  expect(writes).toEqual([
    { path: "labels", body: expect.objectContaining({ name: "forge:blocked" }) },
    { path: "labels", body: expect.objectContaining({ name: "forge:tracked" }) },
  ]);
  await fixCheck(api, "o/r", "actions");
  const body = { default_workflow_permissions: "write", can_approve_pull_request_reviews: true };
  expect(puts).toEqual([["actions/permissions/workflow", body]]);
  const locked = setUp({ "actions/permissions/workflow": 403 });
  await expect(fixCheck(locked.api, "o/r", "actions")).rejects.toThrow("Ask a person who is admin");
});

it("adds the missing JUnit files in a pull request", async () => {
  const { api, writes } = setUp();
  expect(await fixCheck(api, "o/r", "junit")).toMatchObject({ number: 9 });
  const [file] = (writes[0]?.body.tree ?? []) as { content: string }[];
  expect(parseConfig(file?.content).app.junit).toEqual([
    "apps/api/junit.xml",
    "apps/web/junit.xml",
  ]);
});

it("says that the harness of a repo is outdated, and stops nothing for it", async () => {
  const choice = "environments: [claude-code]\nbundles: { review: { mcps: [] } }\n";
  const lock = `commit: ${"b".repeat(40)}\nversion: 1.0.0\nchoice: ${"c".repeat(64)}\nfiles: []\n`;
  const own = { ".forge/harness.yml": choice, ".forge/harness.lock": lock };
  const look = async (version: string, more: object = own) => {
    const checks = await setUp({}, "free", {
      ...files,
      ...fakeCatalog({ version }),
      ...more,
    }).read();
    return checks.filter(({ area }) => area === "Harness");
  };
  expect(await look("2.0.0")).toMatchObject([
    {
      name: "Version 2.0.0 of the harness is there. This repo has 1.0.0",
      ...{ state: "look", page: "config/harness" },
    },
  ]);
  expect(await look("1.0.0")).toEqual([]);
  expect(await look("2.0.0", {})).toEqual([]);
});
