import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { createConnections } from "../agent/connections.js";
import { createTerminals } from "../agent/terminal.js";
import { ExplainedError } from "../core/failure.js";
import { countCalls } from "../core/sessions.js";
import type { ServiceVersion, Updater } from "../core/version.js";
import { createService } from "../daemon/service.js";
import { createApi } from "../github/api.js";
import type { LocalDesk } from "../local/desk.js";
import type { UnattendedHere } from "../local/unattended.js";
import { createApp } from "./app.js";
import type { Asker } from "./ask.js";
import { ghToken } from "./login.js";
import type { Projects } from "./new-project.js";
import { configFile, createRepoList } from "./repo-list.js";
import type { TemplateMaker } from "./template-maker.js";

/** Every use of it fails, which is right for tests that create no project. */
const noMaker = {} as TemplateMaker;
const noAsker = {} as Asker;
const noUnattended = {} as UnattendedHere;
const noLocal = {
  spent: () => ({ usd: 0, whole: true }),
  working: () => 0,
  room: () => 3,
} as unknown as LocalDesk;
const noProjects = {} as Projects;
let folder: string;
let file: string;
let logged: string[];
/** The repos whose sessions the server read. */
let opened: string[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-app-"));
  file = join(folder, "forge/config.yaml");
  logged = [];
  opened = [];
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

let newest: string | undefined;
let updates: string[];
beforeEach(() => {
  newest = undefined;
  updates = [];
});
const state: ServiceVersion = { running: true, version: "0.1.0-beta.4", isOld: false };
const fakeUpdater: Updater = {
  installed: () => "0.1.0-beta.4",
  newest: async () => newest,
  look: async () => ({ own: "0.1.0-beta.4", installed: "0.1.0-beta.4", service: state }),
  serviceVersion: async () => state,
  requireNpm: async () => {},
  requireQuiet: () => {},
  restart: async () => state,
  update: async (version) => {
    updates.push(version);
    return state;
  },
};

type Fakes = {
  app?: ReturnType<typeof open>;
  body?: unknown;
  token?: () => Promise<string>;
  github?: typeof fetch;
  local?: LocalDesk;
};
const open = ({ token, github, local = noLocal }: Fakes = {}) =>
  createApp({
    sessions: async (repo) => {
      opened.push(repo);
      return { ...countCalls([]), skipped: 0 };
    },
    token: "T",
    port: () => 1,
    page: new Map(),
    repos: createRepoList(file),
    own: { commit: "c".repeat(64), story: "story\n" },
    updater: fakeUpdater,
    service: createService(async () => ({ code: 1, stdout: "", stderr: "" }), join(folder, "unit")),
    terminals: createTerminals({ root: folder, environment: {} }),
    projects: noProjects,
    maker: noMaker,
    asker: noAsker,
    local,
    unattended: noUnattended,
    connections: createConnections({ environment: {} }),
    environment: {},
    log: (line) => logged.push(line),
    api: createApi({
      token: token ?? (async () => "secret"),
      fetch: github ?? (async () => Response.json([])),
    }),
  });

async function call(path: string, method = "GET", { body: sent, ...fakes }: Fakes = {}) {
  const app = fakes.app ?? open(fakes);
  const headers = { host: "127.0.0.1:1" };
  const response = await app.request(`http://127.0.0.1:1/T/api/${path}`, {
    method,
    headers,
    ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
  });
  const body = z.looseObject({ error: z.string().optional() }).parse(await response.json());
  return { status: response.status, body };
}

it("AC1 adds and removes repos, and keeps them in one YAML file", async () => {
  expect(await call("repos")).toEqual({ status: 200, body: { repos: [] } });
  expect((await call("repos/o/zoo", "PUT")).body.error).toContain("Make a workspace first");
  await save({ name: "Shop" });
  await call("repos/o/zoo", "PUT");
  await call("repos/O/App.js", "PUT");
  expect((await call("repos/o/app.js", "PUT")).body).toEqual({ repos: ["o/app.js", "o/zoo"] });
  expect(readFileSync(file, "utf8")).toBe(
    "repos:\n  - o/app.js\n  - o/zoo\nworkspaces:\n  - name: Shop\n    repos:\n      - o/zoo\n      - o/app.js\n    parallel: 2\n",
  );
  expect((await call("repos/o/ZOO", "DELETE")).body.repos).toEqual(["o/app.js"]);
  expect((await call("repos")).body).toEqual({ repos: ["o/app.js"] });
});

it("AC1 keeps the other settings of the file, and does not write over a broken one", async () => {
  await save({ name: "Shop" }); // Makes the folder.
  writeFileSync(file, "later: 1\nrepos: [o/r]\nworkspaces: [{ name: Shop, repos: [o/r] }]\n");
  await call("repos/o/s", "PUT");
  expect(readFileSync(file, "utf8")).toContain("later: 1");
  for (const broken of ["repos: [", "repos: 3", "repos: [../x/y]", "text"]) {
    writeFileSync(file, broken);
    const { status, body } = await call("repos/o/t", "PUT");
    expect([status, body.error]).toEqual([502, expect.stringContaining("is not valid")]);
    expect(readFileSync(file, "utf8")).toBe(broken);
  }
});

const save = (workspace: object, was?: string) =>
  call("workspaces", "PUT", { body: { workspace, was } });

it("AC1 of #103 keeps workspaces in the file, with a repo in only one of them", async () => {
  expect((await call("workspaces")).body).toEqual({ workspaces: [], free: [] });
  await save({ name: "Shop", repos: ["o/api", "o/web"], parallel: 3 });
  const { body } = await save({ name: "Blog", repos: ["O/Web"] });
  const workspaces = [
    { name: "Blog", repos: ["O/Web"], parallel: 2 },
    { name: "Shop", repos: ["o/api"], parallel: 3 },
  ];
  expect(body).toEqual({ workspaces, free: [] });
  expect((await call("workspaces")).body).toEqual({ workspaces, free: [] });
  expect((await call("repos")).body).toEqual({ repos: ["o/api", "O/Web"] });
  await save({ name: "Store", repos: ["o/api"], parallel: 1 }, "Shop");
  expect(readFileSync(file, "utf8")).not.toContain("Shop");
});

it("AC3 of #365 adds a repo to the chosen workspace, and never leaves one without a workspace", async () => {
  await save({ name: "Shop", repos: ["o/api"] });
  await save({ name: "Blog" });
  expect((await call("repos/o/web", "PUT")).body.error).toContain("Choose the workspace");
  expect((await call("repos/o/web?workspace=Gone", "PUT")).status).toBe(502);
  await call("repos/o/web?workspace=Blog", "PUT");
  // Adding it again without a choice leaves it where it is.
  await call("repos/O/WEB", "PUT");
  const kept = [
    { name: "Blog", repos: ["O/WEB"] },
    { name: "Shop", repos: ["o/api"] },
  ];
  expect((await call("workspaces")).body).toMatchObject({ workspaces: kept });
  expect((await save({ name: "Shop" }, "Shop")).body.error).toContain(
    "o/api would have no workspace",
  );
  const gone = await call("workspaces", "DELETE", { body: { name: "Shop" } });
  expect(gone.body.error).toContain("Shop still has repos");
  expect((await call("workspaces")).body).toMatchObject({ workspaces: kept, free: [] });
  // From an older Forge, or by hand.
  writeFileSync(file, "repos: [o/old, o/API]\nworkspaces: [{ name: Shop, repos: [o/api] }]\n");
  expect((await call("workspaces")).body).toMatchObject({ free: ["o/old"] });
});

it("AC1 of #103 refuses a name that is taken or cannot be in an address, and a wrong limit", async () => {
  await save({ name: "Shop" });
  expect((await save({ name: "shop" })).body.error).toContain("already a workspace");
  expect((await save({ name: "New" }, "Gone")).body.error).toContain("no workspace");
  for (const wrong of [{ name: "" }, { name: "a/b" }, { name: "x", parallel: 0 }])
    expect((await save(wrong)).status).toBe(502);
  expect((await call("workspaces")).body).toMatchObject({ workspaces: [{ name: "Shop" }] });
});

it("AC1 of #365 keeps the agent of a workspace, and refuses one that forge.yml would refuse", async () => {
  const { body } = await call("agent-choices");
  const [agent] = body.agents as object[];
  expect(agent).toMatchObject({ runtime: "claude-code", model: expect.any(String) });
  await save({ name: "Shop", agent: { ...agent, effort: "high" } });
  const kept = { workspaces: [{ name: "Shop", agent: { ...agent, effort: "high" } }] };
  expect((await call("workspaces")).body).toMatchObject(kept);
  const wrong = await save({ name: "Shop", agent: { ...agent, effort: "huge" } }, "Shop");
  expect(wrong.body.error).toContain("agent.effort");
  expect((await call("workspaces")).body).toMatchObject(kept);
});

it("AC5 of #103 removes a workspace without repos, and takes a removed repo out of it", async () => {
  await save({ name: "Shop", repos: ["o/api", "o/web"] });
  await call("repos/o/WEB", "DELETE");
  expect((await call("workspaces")).body).toMatchObject({ workspaces: [{ repos: ["o/api"] }] });
  await call("repos/o/api", "DELETE");
  await call("workspaces", "DELETE", { body: { name: "Shop" } });
  expect((await call("workspaces")).body).toEqual({ workspaces: [], free: [] });
});

it("AC4 of #103 says which repo has a problem, and still gives the others", async () => {
  await save({ name: "Shop", repos: ["o/gone", "o/web"] });
  const github: typeof fetch = async (address, init) => {
    if (!String(address).endsWith("/graphql")) return Response.json({ workflow_runs: [] });
    const gone = String(init?.body).includes('"gone"');
    return Response.json({ data: { repository: gone ? null : { issues: { nodes: [] } } } });
  };
  expect((await call("stories?workspace=Shop", "GET", { github })).body).toEqual({
    repos: [
      { repo: "o/gone", stories: [], error: expect.stringContaining("no repo o/gone") },
      { repo: "o/web", stories: [] },
    ],
  });
  expect((await call("stories?workspace=x")).status).toBe(502);
});

it.each(["repos/o/..", "repos/o/%2e%2e", "repos/o/a%2Fb", "repos/o/a%3Fb"])(
  "AC1 refuses the name in %s",
  async (path) => {
    expect((await call(path, "PUT")).status).not.toBe(200);
    expect((await call("repos")).body).toEqual({ repos: [] });
  },
);

it("AC1 the file is in the config folder of the person", () => {
  expect(configFile({ XDG_CONFIG_HOME: "/x" })).toBe("/x/forge/config.yaml");
  expect(configFile({ XDG_CONFIG_HOME: "relative" })).toMatch(
    /^\/.*\.config\/forge\/config\.yaml$/,
  );
});

it("AC1 offers the repos of the login that are not archived", async () => {
  const github = async () =>
    Response.json([
      { full_name: "o/a", private: true, archived: false },
      { full_name: "o/b", private: false, archived: true },
    ]);
  const { body } = await call("available", "GET", { github });
  expect(body).toEqual({ repos: [{ name: "o/a", private: true }] });
});

const limited = { "x-ratelimit-remaining": "0" };
it.each<[string, Fakes, string]>([
  ["gh is missing", { token: () => ghToken("/no/such/gh") }, "is not installed. Install it from"],
  ["there is no login", { token: () => ghToken("false") }, "Run `gh auth login`"],
  ["there is no network", { github: () => Promise.reject(new Error("x")) }, "cannot reach GitHub"],
  ["the login ended", { github: async () => new Response("", { status: 401 }) }, "gh auth login"],
  [
    "there were too many requests",
    { github: async () => new Response("", { status: 403, headers: limited }) },
    "Wait some minutes",
  ],
  ["the repo is gone", { github: async () => new Response("", { status: 404 }) }, "no access"],
  ["GitHub changed", { github: async () => Response.json({ a: 1 }) }, "Update Forge"],
])("AC4 says what to do when %s", async (_name, fakes, text) => {
  const { status, body } = await call("available", "GET", fakes);
  expect([status, body.error]).toEqual([502, expect.stringContaining(text)]);
  expect(logged).toEqual([]);
});

it("AC4 gives no details of a mistake of Forge to the page", async () => {
  const token = () => Promise.reject(new Error("detail\u001b[2J"));
  const { status, body } = await call("available", "GET", { token });
  expect([status, body.error]).toEqual([500, expect.stringContaining("terminal")]);
  expect(logged).toEqual(['Error: "detail\\u001b[2J"']);
});

it("AC2, AC3 and AC4 of #113 check a plan and create its issues", async () => {
  const text = `stories: [{ key: cart, title: Cart, story: "I want it.", criteria: ["Given a, then b."] }]`;
  const posts: unknown[] = [];
  const github: typeof fetch = async (_, init) => {
    if (init?.method !== "POST") return Response.json([]);
    posts.push(JSON.parse(String(init.body)));
    return Response.json({ number: 5, html_url: "https://github.com/o/r/issues/5" });
  };
  const send = (path: string, body: object) =>
    call(`repos/o/r/plan/${path}`, "POST", { github, body });
  expect((await send("check", { text })).body).toMatchObject({ stories: [{ key: "cart" }] });
  const wrong = await send("create", { text: "stories: []", keys: ["cart"] });
  expect([wrong.status, wrong.body.error]).toEqual([502, expect.stringContaining("one story")]);
  expect(posts).toEqual([]);
  const { body } = await send("create", { text, keys: ["cart"] });
  expect(body).toMatchObject({ created: [{ key: "cart", number: 5 }] });
  expect(posts).toMatchObject([{ title: "Cart" }]);
});

it("AC4 of #114 starts no program for a request from elsewhere", async () => {
  const calls: string[] = [];
  const spy = (name: string) => () => void calls.push(name);
  const terminals = {
    ...createTerminals({ root: folder, environment: {} }),
    start: async () => void calls.push("start"),
    write: spy("write"),
  };
  const app = createApp({
    sessions: async (repo) => {
      opened.push(repo);
      return { ...countCalls([]), skipped: 0 };
    },
    token: "T",
    port: () => 1,
    page: new Map(),
    repos: createRepoList(file),
    own: { commit: "", story: "" },
    updater: fakeUpdater,
    service: createService(async () => ({ code: 1, stdout: "", stderr: "" }), folder),
    api: createApi({ token: async () => "t" }),
    terminals,
    projects: noProjects,
    maker: noMaker,
    asker: noAsker,
    local: noLocal,
    unattended: noUnattended,
    connections: createConnections({ environment: {} }),
    environment: {},
    log: () => {},
  });
  const start = async (token: string, headers: Record<string, string>, agent = "claude") => {
    const url = `http://127.0.0.1:1/${token}/api/plans/o/r/1/agent/start`;
    const body = JSON.stringify({ agent, cols: 80, rows: 24 });
    return (await app.request(url, { method: "POST", headers, body })).status;
  };
  const host = "127.0.0.1:1";
  expect(await start("X", { host })).toBe(403);
  expect(await start("T", { host, origin: "https://evil.example" })).toBe(403);
  expect(await start("T", { host, origin: "null" })).toBe(403);
  expect(await start("T", { host: "evil.example" })).toBe(403);
  expect(await start("T", { host }, "/bin/sh")).toBe(502);
  expect(calls).toEqual([]);
  expect(await start("T", { host, origin: `http://${host}` })).toBe(200);
  expect(calls).toEqual(["start"]);
});

it("AC1 AC3 AC5 of #73 switch it on, start it again and approve a text, for one repo", async () => {
  const path = "repos/o/r/autopilot";
  const choice = { goal: "Sprint 1", max_per_day: 10, max_open_pulls: 2 };
  expect((await call(path, "PUT", { body: choice })).body.error).toContain("not in your list");
  await save({ name: "Shop" });
  await call("repos/o/r", "PUT");
  await call("repos/o/s", "PUT");
  const yes = { number: 4, digest: "a".repeat(64) };
  const permission = (permission: string) => async (address: unknown) =>
    Response.json({ login: "ann", permission, address: String(address) });
  const approve = (level: string) =>
    call(`${path}/approve`, "POST", { body: yes, github: permission(level) });
  expect((await approve("write")).body.error).toContain("Switch it on first");
  expect((await call(path, "PUT", { body: choice })).status).toBe(200);
  expect((await approve("read")).body.error).toContain("Only a person with write access");
  expect(readFileSync(file, "utf8")).toContain("approved: []");
  expect((await approve("write")).status).toBe(200);

  const saved = () => createRepoList(file).autopilots();
  createRepoList(file).setAutopilot("o/r", (old) => old && { ...old, stopped: true });
  const [before] = saved();
  expect(before).toMatchObject({ ...choice, stopped: true, approved: [yes] });
  await call(path, "PUT", { body: { ...choice, max_per_day: 5 } });
  expect(saved()).toMatchObject([{ max_per_day: 5, stopped: false, approved: [yes] }]);
  expect(Date.parse(saved()[0]?.since ?? "")).toBeGreaterThanOrEqual(
    Date.parse(before?.since ?? ""),
  );
  for (const wrong of [{ max_per_day: 0 }, { max_open_pulls: 0 }, { goal: "" }]) {
    expect((await call(path, "PUT", { body: { ...choice, ...wrong } })).status).toBe(502);
  }
  await call(path, "DELETE");
  expect(saved()).toEqual([]);
});

it("AC3 of #216 opens no session until a person switches it on for this repo", async () => {
  await save({ name: "Shop", repos: ["o/api", "o/web"] });
  const path = (repo: string) => `repos/${repo}/sessions`;
  expect((await call(`${path("o/api")}?days=30`)).body).toEqual({});
  expect((await call(path("o/other"), "PUT")).body.error).toContain("not in your list");
  await call(path("o/web"), "PUT");
  expect((await call(`${path("o/api")}?days=30`)).body).toEqual({});
  expect(opened).toEqual([]);
  expect((await call(`${path("o/WEB")}?days=30`)).body).toMatchObject({ numbers: { calls: 0 } });
  expect(opened).toEqual(["o/WEB"]);

  await call(path("o/web"), "DELETE");
  expect((await call(`${path("o/web")}?days=30`)).body).toEqual({});
  // A repo that comes back later starts with "off" again.
  await call(path("o/web"), "PUT");
  await call("repos/o/web", "DELETE");
  await call("repos/o/web", "PUT");
  expect((await call(`${path("o/web")}?days=30`)).body).toEqual({});
  expect(opened).toHaveLength(1);
});

it("AC1 of #217 keeps the budget of a group, and has none for a repo of another group", async () => {
  await save({ name: "Shop", repos: ["o/web"], budget: 20 });
  await save({ name: "Without", repos: ["o/free"] });
  expect((await call("workspaces")).body).toMatchObject({ workspaces: [{ budget: 20 }, {}] });
  expect((await call("repos/o/free/budget")).body).toEqual({});
  expect((await save({ name: "Shop", budget: 0 }, "Shop")).status).toBe(502);
  await save({ name: "Shop", repos: ["o/web"] }, "Shop");
  expect((await call("budget?workspace=Shop")).body).toEqual({});
});

it("AC2 of #332 installs only the version that is the newest now", async () => {
  newest = "0.1.0-beta.5";
  for (const version of ["0.1.0-beta.6", "latest", ""]) {
    const { status, body } = await call("version", "POST", { body: { version } });
    expect(status).not.toBe(200);
    expect(body.error).toContain("is not the newest version any more");
  }
  expect(updates).toEqual([]);
  expect((await call("version", "POST", { body: { version: newest } })).status).toBe(200);
  expect(updates).toEqual(["0.1.0-beta.5"]);
});

it("AC3 of #339 takes back a removal exactly, once, and keeps what changed after it", async () => {
  const autopilot = {
    ...{ repo: "o/shop", goal: "Sprint 1", max_per_day: 5, max_open_pulls: 2 },
    ...{ since: "2026-12-28T10:00:00.000Z", stopped: false },
    approved: [{ number: 4, digest: "a".repeat(64) }],
  };
  const shops = { name: "Shops", repos: ["o/shop"], parallel: 3, budget: 20 };
  const other = (...repos: string[]) => ({
    name: "Other",
    repos: ["o/api", ...repos],
    parallel: 2,
  });
  const empty = { name: "Empty", repos: [], parallel: 1 };
  const all = {
    repos: ["o/api", "o/shop"],
    workspaces: [empty, other(), shops],
    autopilot: [autopilot],
    sessions: ["o/shop"],
  };
  const read = () => parse(readFileSync(file, "utf8"));
  const cases = [
    ["repos/o/shop", undefined],
    ["workspaces", { name: "Empty" }],
    ["repos/o/shop/autopilot", undefined],
  ] as const;
  await save({ name: "First" }); // Makes the folder.
  for (const [path, body] of cases) {
    writeFileSync(file, JSON.stringify(all));
    const app = open();
    const { body: gone } = await call(path, "DELETE", { app, ...(body && { body }) });
    expect(read()).not.toEqual(all);
    expect((await call("repos/o/new?workspace=Other", "PUT", { app })).status).toBe(200);
    expect((await call("undo", "POST", { app, body: { id: gone.undo } })).status).toBe(200);
    expect(read()).toEqual({
      ...all,
      repos: ["o/api", "o/new", "o/shop"],
      workspaces: [empty, other("o/new"), shops],
    });
    const again = await call("undo", "POST", { app, body: { id: gone.undo } });
    expect(again.body.error).toContain("too late");
  }
});

it("AC3 of #256 changes no permission for a request from elsewhere, or without a yes", async () => {
  const changes: unknown[] = [];
  const local = {
    ...noLocal,
    look: async () => ({ checks: [], service: false }),
    allow: (...input: unknown[]) => void changes.push(input),
    forbid: async (repo: string) => {
      changes.push(repo);
      return [];
    },
    runs: () => [],
  } as LocalDesk;
  const app = open({ local });
  const send = async (method: string, body?: object, headers = {}, token = "T") => {
    const init = { method, headers: { host: "127.0.0.1:1", ...headers } };
    const url = `http://127.0.0.1:1/${token}/api/repos/o/r/local`;
    return (await app.request(url, { ...init, ...(body && { body: JSON.stringify(body) }) }))
      .status;
  };
  const yes = { max_usd: 3, confirmed: true };
  expect(await send("PUT", yes, { origin: "https://evil.example" })).toBe(403);
  expect(await send("DELETE", undefined, { origin: "null" })).toBe(403);
  expect(await send("PUT", yes, {}, "X")).toBe(403);
  expect(await send("PUT", { max_usd: 3 })).toBe(502);
  expect(await send("PUT", { max_usd: -1, confirmed: true })).toBe(502);
  expect(changes).toEqual([]);
  expect(await send("PUT", yes)).toBe(200);
  expect(await send("DELETE")).toBe(200);
  expect(changes).toEqual([["o/r", 3], "o/r"]);
  expect((await call("repos/o/r/local/runs", "GET", { app })).body).toEqual({ runs: [] });
});

it("AC3 of #256 pays again and publishes only with what the person saw", async () => {
  const asked: unknown[] = [];
  const note =
    (name: string) =>
    async (...input: unknown[]) => {
      asked.push([name, ...input]);
      return {};
    };
  const names = ["plan", "cancel", "retry", "publish"];
  const local = {
    ...noLocal,
    ...Object.fromEntries(names.map((name) => [name, note(name)])),
  } as unknown as LocalDesk;
  const app = open({ local });
  const post = async (path: string, body: object = {}) =>
    (await call(`repos/o/r/local/${path}`, "POST", { app, body })).status;
  const seen = "a".repeat(64);
  expect(await post("runs/5/retry")).toBe(502);
  expect(await post("runs/5/publish", { normal: true })).toBe(502);
  expect(await post("runs/..%2F5/cancel")).not.toBe(200);
  expect(asked).toEqual([]);
  expect(await post("stories/9/check")).toBe(200);
  expect(await post("runs/5/cancel")).toBe(200);
  expect(await post("runs/5/retry", { confirmed: true })).toBe(200);
  expect(await post("runs/5/publish", { patch: seen })).toBe(200);
  expect(asked).toEqual([
    ["plan", "o/r", 9],
    ["cancel", "o/r", 5],
    ["retry", "o/r", 5],
    ["publish", "o/r", 5, { patch: seen }],
  ]);
});

it("AC3 of #257 one request starts a story here, and says why another did not", async () => {
  const asked: unknown[] = [];
  const local = {
    ...noLocal,
    start: async (...input: unknown[]) => {
      asked.push(input);
      if (input[1] === 4) throw new ExplainedError("The service of Forge does not run.");
      return { run: 5 };
    },
  } as LocalDesk;
  const [text, here] = ["a".repeat(64), "b".repeat(64)];
  const stories = [3, 4].map((number) => ({ repo: "o/r", number, digest: text, here }));
  const app = open({ local });
  const { body } = await call("start", "POST", { app, body: { stories } });
  expect(body).toEqual({
    results: [
      { repo: "o/r", number: 3 },
      { repo: "o/r", number: 4, error: "The service of Forge does not run." },
    ],
  });
  expect(asked).toEqual([
    ["o/r", 3, { text, plan: here }],
    ["o/r", 4, { text, plan: here }],
  ]);
});

it("AC4 of #434 saves a template under one name, and takes back that it is removed", async () => {
  const app = open();
  const one = { name: "Mine", source: "o/catalog", bundles: { fix: { mcps: [] } } };
  const put = (body: object) => call("harness-templates", "PUT", { app, body });
  const saved = () => parse(readFileSync(file, "utf8")).harness_templates;
  expect((await put(one)).status).toBe(200);
  expect((await put({ ...one, name: " mine ", level: "economy" })).status).toBe(200);
  const now = [{ ...one, name: "mine", level: "economy" }];
  expect(saved()).toEqual(now);
  const refused = [
    { name: "" },
    { name: "Build and review" },
    { source: "../here" },
    { bundles: {} },
  ];
  for (const wrong of refused) expect((await put({ ...one, ...wrong })).status).toBe(502);
  expect(saved()).toEqual(now);
  const { body } = await call("harness-templates", "DELETE", { app, body: { name: "mine" } });
  expect(saved()).toEqual([]);
  await call("undo", "POST", { app, body: { id: body.undo } });
  expect(saved()).toEqual(now);
});
