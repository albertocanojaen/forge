import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ServerType } from "@hono/node-server";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";

import { createConnections } from "../agent/connections.js";
import { createTerminals, type Terminals } from "../agent/terminal.js";
import { writeCosts } from "../core/cost.js";
import { KIT_CSS } from "../core/design-kit.fake.js";
import { ExplainedError, failureComment } from "../core/failure.js";
import { fakeCatalog } from "../core/harness.fake.js";
import { type RunRecord, writeRecords } from "../core/run-record.js";
import type { Updater, VersionState } from "../core/version.js";
import { createService, unitText } from "../daemon/service.js";
import { createApi } from "../github/api.js";
import { fakeBlockers } from "../github/blockers.fake.js";
import { fakeRepo } from "../github/repo.fake.js";
import type { AdmissionGitHub } from "../local/admission.js";
import type { LocalPlan } from "../local/desk.js";
import { openJournal } from "../local/journal.js";
import { createProject } from "../local/local.fake.js";
import type { Check } from "../local/readiness.js";
import { proofComment } from "../report/proof-comment.js";
import type { Pulse } from "./pulse.js";
import { startUi } from "./ui.js";

const web = "https://github.com/o/shop";
const bot = { login: "github-actions", __typename: "Bot" };
const TITLE = "Show <img src=x onerror=alert(1)> as text";

const WAITING = {
  number: 3,
  title: "Show the price",
  url: `${web}/issues/3`,
  body: "## Acceptance criteria\n\n- AC1: Given a cart, then it has a price.\n\n<!-- hidden -->",
  labels: { nodes: [] },
};

/** What the fake GitHub knows. A test can change it while the page is open. */
let github: {
  login: boolean;
  running: boolean;
  /** No story has started. */
  empty?: boolean;
  /** What run 71 cost, and when it started. */
  spent?: { at: string; usd: number };
  /** The stories that Insights counts, by the days that it asks for. */
  past?: (days: number) => ReturnType<typeof pastStory>[];
  /** The text of the story that has no run yet. */
  /** The last run of the story that stopped. */
  last?: RunRecord;
  /** The names on GitHub. Without them there is only "main". */
  branches?: string[];
  waiting?: string;
  /** The labels of that story. */
  labels?: string[];
  /** With this, one more story waits for issue 29. */
  blockers?: { open?: string[]; closed?: string[] };
  writes: string[];
  planned: object[];
  project: boolean;
  /** The commit of the template in `own`. */
  sha: string;
  /** The new text of issue 1. */
  body?: string;
  /** The check of pull request 12 failed. */
  failing?: boolean;
  checks?: { command: string; status: "passed" | "failed" }[];
  /** Another proof for the pull requests of Forge. */
  proof?: string;
  /** The ids of the pull requests that are drafts. With it, pull request 12 is in the list. */
  drafts?: string[];
  /** GitHub Free has none for private repos. */
  noDrafts?: boolean;
  /** What was deployed to each environment, the newest first. */
  deployed?: Record<string, object[]>;
  /** What an app says when Forge asks it. */
  pulse?: Pulse;
  /** Pull request 12 is merged. */
  merged?: boolean;
  /** What a person wrote on pull request 12. */
  comments?: string[];
  /** What the agent asks about story 2, which stopped. */
  asks?: string;
  /** The new text of issue 3. */
  patched?: { title: string; body: string };
};
let shop: ReturnType<typeof fakeRepo>;
/** The harness of Forge, only in a test that has one. */
let harness: ReturnType<typeof fakeRepo> | undefined;
/** The open issues of the milestone. */
let strangers: object[];
/** What the repo has. A person can merge something while the page is open. */
let files: Record<string, string>;
let active: boolean;
/** What this computer has for local runs. */
let computer: Check[];
/** What went to the service of this computer. */
let startedHere: { repo: string; issue: number; plan: string }[];
let published: { patch: string; normal?: boolean | undefined }[];
let folder: string;
let server: ServerType | undefined;
let terminals: Terminals;
let url: string;

const HERE: LocalPlan = {
  ...{ issue: 3, title: "Show the price", criteria: ["AC1"], base: "develop", sha: "c".repeat(40) },
  agent: { runtime: "claude-code", model: "claude-sonnet-5-6" },
  ...{ limit: 4, minutes: 30, commands: ["npm ci", "npm test"], tools: "Node 24.0.0, npm 11.0.0" },
  ...{ isReviewed: true, digest: "d".repeat(64) },
};
const issue = (number: number, title: string, blocked = false) => ({
  number,
  title,
  url: `${web}/issues/${number}`,
  state: "OPEN",
  createdAt: "2026-01-02T00:00:00Z",
  labels: { nodes: blocked ? [{ name: "forge:blocked" }] : [] },
  comments: {
    nodes: blocked
      ? [
          {
            author: bot,
            body: failureComment({
              job: "implement",
              cancelled: false,
              reason: github.asks ?? "The agent reached its limit of 60 turns.",
              asked: github.asks !== undefined,
              runUrl: `${web}/actions/runs/70/attempts/1`,
              ...(github.last && {
                records: [github.last],
                cost: { run: github.last.run, attempt: 1, usd: 0, whole: false },
              }),
            }),
          },
        ]
      : [],
  },
});
/** A story that a model finished in one round, or in two. */
const pastStory = (number: number, model: string, usd: number, rounds = 1, merged = true) => {
  const run = 100 + number;
  const round = (one: number): RunRecord => ({
    ...{ run, attempt: 1, round: one, job: "implement", status: "ok", ms: 60_000 },
    used: { runtime: "claude-code", model, effort: null, tokens: null },
    ...{ usd: usd / rounds, whole: true, proven: one === rounds ? 2 : 1, criteria: 2 },
  });
  const records = Array.from({ length: rounds }, (_, i) => round(i + 1));
  const body = `x\n\n${writeRecords(records)}\n\n${writeCosts([{ run, attempt: 1, usd, whole: true }])}`;
  const labels = ["forge:ready", number % 3 === 0 ? "bug" : "feature"];
  return {
    ...issue(number, `Story ${number}`),
    ...{ state: "CLOSED", labels: { nodes: labels.map((name) => ({ name })) } },
    comments: { nodes: [{ author: bot, body }], totalCount: 1 },
    timelineItems: { nodes: [] },
    merged,
  };
};
const passed = { name: "AC1 x", status: "passed" as const, criteria: ["AC1"] };
const proofWith = (checks?: { command: string; status: "passed" | "failed" }[]) =>
  proofComment({
    answer: "I used the name <b>cart</b>.",
    criteria: [{ id: "AC1", text: "Given a cart, when it is empty, then the page says so." }],
    results: { report: { passed: 1, failed: 0, skipped: 0, tests: [passed] }, checks },
    screenshots: { saved: ["AC1-cart.png"], skipped: [], complete: true },
    run: { costUsd: 0.42, durationMs: 90_000 },
    commit: "abc",
    runUrl: `${web}/actions/runs/71/attempts/1`,
    resultsUrl: undefined,
    screenshotsUrl: undefined,
  });

/** One criterion is proven, one failed and one has no test. */
const openProof = (commit: string) =>
  proofComment({
    criteria: [
      { id: "AC1", text: "Given a cart, when it is empty, then the page says so." },
      { id: "AC2", text: "Given a sold painting, when a guest adds it, then the cart refuses it." },
      { id: "AC3", text: "Given a cart, when a guest pays, then the order is saved." },
    ],
    results: {
      report: {
        ...{ passed: 1, failed: 1, skipped: 0 },
        tests: [passed, { name: "AC2 sold", status: "failed", criteria: ["AC2"] }],
      },
    },
    screenshots: { saved: [], skipped: [], complete: true },
    run: { costUsd: 0.42, durationMs: 90_000 },
    ...{ commit, runUrl: `${web}/actions/runs/71/attempts/1` },
    ...{ resultsUrl: undefined, screenshotsUrl: undefined },
  });

const answer: typeof fetch = async (address, init) => {
  if (harness && `${address} ${init?.body ?? ""}`.includes("forge-harness"))
    return harness.send(address, init);
  if (github.sha && String(address).includes("/git/ref/")) {
    return Response.json({ object: { sha: github.sha } });
  }
  const path = String(address);
  const { method = "GET" } = init ?? {};
  if (path.endsWith("/issues/12/comments")) {
    github.comments = [...(github.comments ?? []), JSON.parse(String(init?.body)).body];
    return Response.json({ id: 1 }, { status: 201 });
  }
  if (path.endsWith("/issues/8")) {
    return Response.json({ state: "open", title: "Connect the database", body: "", labels: [] });
  }
  if (/\/issues\/[12](\/|$)/.test(path)) {
    if (method !== "GET") github.writes.push(`${method} ${path.split("/repos/")[1]}`);
    if (method === "PATCH") github.body = JSON.parse(String(init?.body)).body;
    const body = github.body ?? WAITING.body.replace("<!-- hidden -->", "");
    return Response.json({ state: "open", title: "Say when the cart is empty", body, labels: [] });
  }
  if (/\/(issues\/3|runs\/71\/cancel)/.test(path)) {
    if (method !== "GET") github.writes.push(`${method} ${path.split("/repos/")[1]}`);
    if (method === "PATCH") Object.assign(github, { patched: JSON.parse(String(init?.body)) });
    return Response.json({
      state: "open",
      title: WAITING.title,
      body: github.waiting ?? WAITING.body,
      labels: [],
    });
  }
  if (path.includes("/issues?milestone=")) return Response.json(strangers);
  if (path.includes("/collaborators/")) {
    return Response.json({ permission: path.includes("/ann/") ? "admin" : "read" });
  }
  if (path.includes("/milestones")) {
    const one = { number: 1, title: "Sprint 1", open_issues: 1, closed_issues: 2 };
    return Response.json([one]);
  }
  if (/\/repos\/o\/shop\/issues(\?|$)/.test(path)) {
    if (method === "GET") return Response.json(github.planned);
    const { title, body, labels } = JSON.parse(String(init?.body));
    const number = 20 + github.planned.length;
    const issue = { number, title, body, labels, html_url: `${web}/issues/${number}` };
    github.planned.push(issue);
    return Response.json(issue, { status: 201 });
  }
  if (/\/pulls\/\d+\/merge$/.test(path)) {
    github.writes.push(`${path.split("/repos/")[1]} ${init?.body}`);
    return Response.json({ merged: true });
  }
  if (path.endsWith("/user")) return Response.json({ login: "ann", id: 7 });
  if (path.includes("/user/orgs")) return Response.json([{ login: "team" }]);
  if (path.endsWith("/user/repos") && method === "POST") {
    github.writes.push(String(init?.body));
    github.project = true;
    return Response.json({ id: 5 }, { status: 201 });
  }
  if (path.includes("/repos/ann/tea-shop")) {
    if (!github.project) return new Response("{}", { status: 404 });
    if (/\/(issues|labels)\?/.test(path)) return Response.json([]);
    if (path.endsWith("/issues")) {
      github.planned.push(JSON.parse(String(init?.body)));
      const number = github.planned.length;
      return Response.json({
        number,
        html_url: `https://github.com/ann/tea-shop/issues/${number}`,
      });
    }
    if (method === "POST" || path.endsWith("/tea-shop")) return Response.json({ id: 5 });
  }
  if (path.includes("/user/repos")) {
    return Response.json([
      { full_name: "o/shop", private: true, archived: false },
      { full_name: "o/site", private: false, archived: false },
    ]);
  }
  if (/\/runs\/7[01]\/jobs\?/.test(path)) {
    const job = (name: string, status = "completed", conclusion: string | null = "success") => ({
      ...{ id: name === "verify" ? 78 : 1, name: `forge / ${name}`, status, conclusion },
      html_url: `${web}/actions/runs/71/job/${name.length}`,
      started_at: "2026-01-03T00:00:00Z",
      completed_at: status === "completed" ? "2026-01-03T00:01:05Z" : null,
    });
    const first = [job("build"), job("gate")];
    const jobs = github.running
      ? [...first, job("implement", "in_progress", null)]
      : [...first, job("implement"), job("publish"), job("verify"), job("report")];
    return Response.json({ jobs });
  }
  if (path.endsWith("/pulls/12")) return Response.json({ head: { sha: "c".repeat(40) } });
  if (path.includes("/check-runs?")) {
    const run = { id: 77, name: "CI", conclusion: "failure", app: { slug: "github-actions" } };
    return Response.json({ check_runs: [run] });
  }
  if (path.endsWith("/actions/jobs/77/logs")) {
    return new Response(null, { status: 302, headers: { location: "https://store.example/log" } });
  }
  if (path.endsWith("/actions/jobs/78/logs")) {
    return new Response(null, { status: 302, headers: { location: "https://store.example/lint" } });
  }
  if (path === "https://store.example/lint") {
    const said = "Running: pnpm lint\n::stop-commands::***\n× Sort these imports.\n\n::***::\n";
    return new Response(`${said}Check "pnpm lint": failed.\n`);
  }
  if (path === "https://store.example/log") {
    return new Response("##[group]Run test\n##[endgroup]\n✖ <b>no table</b>\n##[error]exit code 1");
  }
  if (path.includes("/pulls/12/files")) {
    const file = { filename: "src/cart.ts", status: "added", additions: 2, deletions: 0 };
    const added = Array.from({ length: 60 }, (_, i) => `+line ${i} ${"x".repeat(200)}`);
    const patch = ["@@ -7,2 +7,62 @@", " same", "-old", "+<img src=x onerror=alert(1)>", ...added];
    return Response.json([{ ...file, patch: patch.join("\n") }]);
  }
  if (path.includes("/actions/runs?")) {
    const run = {
      html_url: `${web}/actions/runs/71`,
      display_title: "Say when the cart is empty",
      path: ".github/workflows/forge.yml",
      status: github.running ? "in_progress" : "completed",
      conclusion: github.running ? null : "success",
      created_at: github.spent?.at ?? "2026-01-03T00:00:00Z",
      run_started_at: github.spent?.at ?? "2026-01-03T00:00:00Z",
      run_attempt: 1,
    };
    return Response.json({ workflow_runs: [run] });
  }
  if (!path.endsWith("/graphql")) return shop.send(address, init);
  const { query, variables } = JSON.parse(String(init?.body));
  const [, change] = /^mutation[^{]*\{\s*(\w+PullRequest\w*)/.exec(query) ?? [];
  if (change) {
    if (github.noDrafts) return Response.json({ data: { [change]: null }, errors: [{}] });
    const isDraft = change === "convertPullRequestToDraft";
    const others = (github.drafts ?? []).filter((id) => id !== variables.id);
    github.drafts = isDraft ? [...others, variables.id] : others;
    return Response.json({ data: { [change]: { pullRequest: { isDraft } } } });
  }
  if (query.includes("environments(first")) {
    const environments = { nodes: Object.keys(github.deployed ?? {}).map((name) => ({ name })) };
    const branches = { defaultBranchRef: { name: "develop" }, main: { name: "main" } };
    return Response.json({ data: { repository: { ...branches, config: null, environments } } });
  }
  if (query.includes("deployments(environments")) {
    const { owner: _, name: __, ...wanted } = JSON.parse(String(init?.body)).variables;
    const repository = Object.fromEntries(
      Object.entries<string[]>(wanted).map(([key, [name = ""]]) => [
        key,
        { nodes: github.deployed?.[name] },
      ]),
    );
    return Response.json({ data: { repository } });
  }
  if (query.includes("issueOrPullRequest")) {
    return Response.json(fakeBlockers(variables, github.blockers ?? {}));
  }
  if (query.includes("refPrefix")) {
    const refs = {
      nodes: (github.branches ?? ["main"]).map((name) => ({ name })),
      pageInfo: { hasNextPage: false, endCursor: null },
    };
    return Response.json({ data: { repository: { defaultBranchRef: { name: "main" }, refs } } });
  }
  if (query.includes("expression: $p0")) return shop.send(address, init);
  if (query.includes("statusCheckRollup")) {
    const proof = github.proof && { author: bot, body: github.proof };
    const pull = (number: number, title: string, head: string, base: string, state?: string) => ({
      ...{ id: `P${number}`, number, title, url: `${web}/pull/${number}` },
      isDraft: github.drafts?.includes(`P${number}`) ?? false,
      ...{ headRefName: head, baseRefName: base, headRefOid: "abc", isCrossRepository: false },
      mergeable: "MERGEABLE",
      ...{ body: "", comments: { nodes: proof && head.startsWith("forge/") ? [proof] : [] } },
      commits: { nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] },
    });
    const nodes = [
      ...(github.failing || github.drafts
        ? [pull(12, "Say when the cart is empty", "forge/issue-1", "develop", "FAILURE")]
        : []),
      pull(31, "Show the price", "forge/issue-3", "develop", "SUCCESS"),
      pull(32, "Release develop to main", "develop", "main", "SUCCESS"),
      pull(33, "Skip staging", "feature/x", "main", "SUCCESS"),
      pull(34, "Break the build", "feature/y", "develop", "FAILURE"),
      pull(35, "Test nothing", "feature/z", "develop"),
    ].filter(({ number }) => !github.writes.some((one) => one.includes(`/${number}/merge`)));
    const repository = {
      ...{ defaultBranchRef: { name: "develop" }, main: { name: "main" }, config: null },
      verify: null,
      pullRequests: { nodes },
    };
    return Response.json({ data: { repository } });
  }
  if (query.includes("states: OPEN")) {
    const after = { ...WAITING, number: 5, title: "Pay the cart" };
    after.body = "## Acceptance criteria\n\n- AC1: x\n\n## Blocked by\n\n- #29\n";
    const nodes = [
      ...(github.blockers ? [after] : []),
      {
        ...WAITING,
        body: github.waiting ?? WAITING.body,
        labels: { nodes: (github.labels ?? []).map((name) => ({ name })) },
      },
      { ...WAITING, number: 4, title: "Only an idea", body: "Later" },
    ];
    return Response.json({
      data: { repository: { issues: { nodes: github.empty ? [] : nodes } } },
    });
  }
  if (github.spent && variables.since) {
    const cost = { run: 71, attempt: 1, usd: github.spent.usd, whole: true };
    const comment = { author: bot, body: `x\n\n${writeCosts([cost])}` };
    const story = {
      ...issue(1, "Say when the cart is empty"),
      ...{ comments: { nodes: [comment], totalCount: 1 }, timelineItems: { nodes: [] } },
    };
    const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [story] };
    return Response.json({ data: { repository: { issues } } });
  }
  if (github.past && variables.since) {
    const days = Math.round((Date.now() - Date.parse(variables.since)) / 86_400_000);
    const nodes = github.past(days);
    const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
    return Response.json({ data: { repository: { issues } } });
  }
  if (github.spent && query.includes("mergedAt")) {
    return Response.json({ data: { repository: { i1: { nodes: [] } } } });
  }
  if (github.past && query.includes("mergedAt")) {
    const merged = {
      ...{ number: 90, url: `${web}/pull/90`, state: "MERGED", isCrossRepository: false },
      ...{ mergedAt: "2026-01-04T00:00:00Z", comments: { nodes: [], totalCount: 0 } },
    };
    const all = new Map(github.past(365).map((story) => [`i${story.number}`, story.merged]));
    const names = [...query.matchAll(/(i\d+): pullRequests/g)].map(([, name = ""]) => name);
    const repository = Object.fromEntries(
      names.map((name) => [name, { nodes: all.get(name) ? [merged] : [] }]),
    );
    return Response.json({ data: { repository } });
  }
  const issues = [issue(1, "Say when the cart is empty"), issue(2, TITLE, true)];
  const pull = {
    number: 12,
    url: `${web}/pull/12`,
    state: github.merged ? "MERGED" : "OPEN",
    isCrossRepository: false,
    headRefOid: "abc",
    comments: {
      nodes: [
        { author: bot, body: github.proof ?? proofWith(github.checks) },
        ...(github.comments ?? []).map((body) => ({
          ...{ author: { login: "ann", __typename: "User" }, authorAssociation: "OWNER", body },
        })),
      ],
    },
  };
  const repository = query.includes("issues(")
    ? { issues: { nodes: github.empty ? [] : issues } }
    : { i1: { nodes: github.running ? [] : [pull] }, i2: { nodes: [] } };
  return Response.json({ data: { repository } });
};

let version: VersionState;
const fakeUpdater = (): Updater => ({
  installed: () => version.installed,
  newest: async () => version.newest,
  look: async () => version,
  serviceVersion: async () => version.service,
  requireNpm: async () => {},
  requireQuiet: () => {},
  restart: async () => {
    const service = { running: true, version: version.installed, isOld: false };
    version = { ...version, service };
    return service;
  },
  update: async (installed) => {
    const { own, service } = version;
    version = { own, installed, service: { ...service, isOld: true } };
    return version.service;
  },
});

test.beforeEach(async () => {
  const [own, service] = ["0.1.0-beta.4", { running: false, version: undefined, isOld: false }];
  version = { own, installed: own, service };
  github = { login: true, running: true, writes: [], planned: [], project: false, sha: "" };
  active = true;
  startedHere = [];
  published = [];
  computer = [
    { id: "isolation", found: "a worker can run here" },
    { id: "key", found: "there is one" },
  ];
  strangers = [];
  files = {
    "package.json": '{ "scripts": { "test": "vitest run" } }',
    "forge.yml": "agent: { max_usd: 2 }\n",
  };
  harness = undefined;
  shop = fakeRepo(files, {
    pulls: [],
    "actions/secrets": { secrets: [] },
    "actions/permissions": 403,
  });
  folder = mkdtempSync(join(tmpdir(), "forge-page-"));
  const token = async () => {
    if (github.login) return "t";
    throw new ExplainedError("You are not logged in to GitHub. Run `gh auth login` in a terminal.");
  };
  // Only an agent that a test puts there, never one of this computer.
  const environment = { PATH: `${folder}:/usr/bin:/bin` };
  terminals = createTerminals({ root: join(folder, "plans"), environment, graceMs: 300 });
  server = await startUi({
    terminals,
    pulse: async () => github.pulse ?? { state: "unknown" },
    connections: createConnections({ environment: { ...environment, HOME: folder } }),
    templates: {
      root: join(folder, "templates"),
      token,
      urlOf: () => `file://${join(folder, "own")}`,
    },
    projects: {
      root: join(folder, "projects"),
      token,
      urlOf: () => `file://${join(folder, "remote.git")}`,
      make: async ({ parent, plan, onStep }) => {
        const { name } = plan.project;
        onStep?.("Making the app");
        mkdirSync(join(parent, name), { recursive: true });
        writeFileSync(join(parent, name, "package.json"), "{}");
        return join(parent, name);
      },
    },
    ask: {
      token,
      copy: async ({ folder: to }) => {
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(to, path)), { recursive: true });
          writeFileSync(join(to, path), text);
        }
      },
    },
    // Never the runs of this computer.
    local: { data: join(folder, "data"), check: async () => computer },
    desk: {
      room: () => 3,
      plan: async (_repo, issue) => ({ ...HERE, issue }),
      start: async (repo, issue, seen) => {
        startedHere.push({ repo, issue, plan: seen.plan });
        return { run: 5 };
      },
      retry: async () => {
        throw new ExplainedError("The issue changed. End this run, and start the story again.");
      },
      publish: async (_repo, _run, seen) => {
        published.push(seen);
        return seen.normal ? { pull: 40 } : { normal: true };
      },
    },
    unattended: { version: "1.0.0", github: async () => admission, token: async () => "t" },
    args: [],
    environment: { DOCS_KEY: "a-secret-value" },
    log: () => {},
    port: 0,
    folder: join(import.meta.dirname, "../../dist/ui"),
    config: join(folder, "config.yaml"),
    sessions: { folder: join(folder, "sessions"), repoOf: async () => "o/shop" },
    api: createApi({ token, fetch: answer }),
    updater: fakeUpdater(),
    service: createService(
      async (program, args) => {
        if (args.includes("start")) active = true;
        if (args.includes("stop")) active = false;
        const state = `ActiveState=${active ? "active" : "inactive"}\nStateChangeTimestamp=today`;
        const stdout = program === "journalctl" ? "o/shop #1 <b>is running</b>" : state;
        return { code: 0, stdout, stderr: "" };
      },
      join(folder, "forge.service"),
    ),
    own: { commit: "c".repeat(64), story: "story\n" },
    open: async (address) => {
      url = address;
      return true;
    },
  });
  expect(server).toBeDefined();
  writeFileSync(join(folder, "config.yaml"), EMPTY);
});
test.afterEach(async () => {
  await terminals.stopAll();
  server?.close();
  rmSync(folder, { recursive: true, force: true });
});
/** A story in the list of the screen, not in the sidebar. */
const storyRow = (page: Page, text: string) =>
  page.getByRole("main").getByRole("listitem").filter({ hasText: text });
/** A step of a plan, in the list above it. */
const step = (page: Page, name: string) =>
  page.getByRole("list", { name: "Steps" }).getByRole("button", { name, exact: true });
/** Puts a plan of a person in the field and checks it. */
const checkPlan = async (page: Page, text: string) => {
  await page.getByLabel("Text of forge-plan.yaml").fill(text);
  await page.getByRole("button", { name: "Check the plan" }).click();
};
const GREEN_AND_RED = {
  light: ["rgb(230, 244, 234)", "rgb(251, 233, 231)"],
  dark: ["rgb(20, 48, 29)", "rgb(58, 26, 24)"],
} as const;
/** A person made the first workspace already, and it is still empty. */
const EMPTY = "workspaces: [{ name: My work }]\n";
const withShop = () =>
  writeFileSync(
    join(folder, "config.yaml"),
    "repos: [o/shop]\nworkspaces: [{ name: My work, repos: [o/shop] }]\n",
  );

test("AC1 adds a repo from the list, which is still there after a reload", async ({ page }) => {
  await page.goto(`${url}#/new`);
  await page.getByLabel("Find a repo").fill("sho");
  await expect(page.getByRole("button", { name: "Add o/site" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add o/shop" }).click();
  await expect(page.getByRole("navigation").getByTitle("o/shop")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("navigation").getByTitle("o/shop")).toBeVisible();
  await page.getByRole("link", { name: /^Configuration/ }).click();
  await page.getByRole("link", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByRole("heading", { name: "My work" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Add a repo" })).toBeVisible();
});

test("AC3 AC4 of #339 removes a repo in its own tab, and Undo brings back its group too", async ({
  page,
}) => {
  const list = "repos: [o/shop]\nworkspaces:\n  - { name: Shops, repos: [o/shop], parallel: 3 }\n";
  writeFileSync(join(folder, "config.yaml"), list);
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByRole("heading", { name: "Agent", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove from list" })).toHaveCount(0);
  await page.getByRole("link", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove from list" }).click();
  const group = page.getByRole("region", { name: "Shops" });
  await expect(group.getByTitle("o/shop")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("o/shop is no longer in your list.");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(group.getByTitle("o/shop")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("It is back as before.");
  await page.getByRole("button", { name: "Close the notification" }).click();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("AC1 AC2 of #339 turns only the pressed button, and the notification waits for the pointer", async ({
  page,
}) => {
  await page.clock.install();
  let answer = () => {};
  const asked = new Promise<void>((done) => {
    answer = done;
  });
  await page.route(/\/api\/repos\/o\/shop\?/, async (route) => {
    await asked;
    await route.continue();
  });
  await page.goto(`${url}#/new`);
  const add = page.getByRole("button", { name: "Add o/shop" });
  await add.click();
  await expect(add).toBeDisabled();
  await expect(add).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("[aria-busy]")).toHaveCount(1);
  answer();
  const said = page.getByRole("status").filter({ hasText: "o/shop is in My work." });
  await said.hover();
  await page.clock.runFor(20_000);
  await expect(said).toBeVisible();
  await page.mouse.move(0, 0);
  await page.clock.runFor(8_000);
  await expect(said).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`AC2 AC3 of #340 shows a change in color in its own frame in ${colorScheme} mode`, async ({
    page,
  }) => {
    withShop();
    github.running = false;
    await page.emulateMedia({ colorScheme });
    await page.goto(`${url}#/w/o/shop/s/1`);
    await page.getByRole("list", { name: "Changed files" }).getByText("src/cart.ts").click();
    const frame = page.getByRole("region", { name: "Changes in src/cart.ts" });
    const added = frame.locator("[data-kind=added]").first();
    const removed = frame.locator("[data-kind=removed]");
    await expect(added).toContainText("8+<img src=x onerror=alert(1)>");
    await expect(removed).toContainText("8−old");
    const [good, bad] = colorScheme === "light" ? GREEN_AND_RED.light : GREEN_AND_RED.dark;
    await expect(added).toHaveCSS("background-color", good);
    await expect(removed).toHaveCSS("background-color", bad);
    const main = page.getByRole("main");
    const before = await main.evaluate((element) => element.scrollTop);
    await frame.evaluate((element) => element.scrollTo(300, 9_999));
    expect(
      await frame.evaluate((e) => [e.clientHeight <= 480, e.scrollLeft, e.scrollTop > 0]),
    ).toEqual([true, 300, true]);
    expect(await main.evaluate((element) => element.scrollTop)).toBe(before);
    expect(await main.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });
}

test("AC1 of #340 shows the shape of what loads, and stands still when the system asks for it", async ({
  page,
}) => {
  withShop();
  await page.emulateMedia({ reducedMotion: "reduce" });
  let answer = () => {};
  const asked = new Promise<void>((done) => {
    answer = done;
  });
  await page.route("**/api/repos/o/shop/settings", async (route) => {
    await asked;
    await route.continue();
  });
  await page.goto(`${url}#/w/o/shop/config/agent`);
  const loading = page.getByRole("main").getByRole("status");
  await expect(loading).toHaveText("Reading forge.yml");
  const lines = loading.locator("[aria-hidden]");
  await expect(lines).toBeVisible();
  await expect(lines).toHaveCSS("animation-name", "none");
  answer();
  await expect(page.getByRole("button", { name: "Nothing changed" })).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test("AC5 of #339 keeps the sections on the screen", async ({ page }) => {
  withShop();
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await page.getByRole("button", { name: "Nothing changed" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "Agent", exact: true })).not.toBeInViewport();
  await expect(page.getByRole("link", { name: "Harness", exact: true })).toBeInViewport();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`shows the logo, the tab icon and the fonts in ${colorScheme} mode`, async ({ page }) => {
    withShop();
    const problems: string[] = [];
    page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    await page.emulateMedia({ colorScheme });
    await page.goto(`${url}#/w/o/shop/config`);
    const logo = page.getByRole("navigation").getByRole("img", { name: "Forge" });
    await expect(logo).toHaveCount(1);
    await expect(logo).toHaveAttribute("src", new RegExp(`/logo-${colorScheme}-`));
    const icon = await page.locator("link[rel=icon]").getAttribute("href");
    const answer = await page.request.get(new URL(icon ?? "", page.url()).href);
    expect(answer.headers()["content-type"]).toBe("image/svg+xml");
    await expect(page.getByText("Files of Forge")).toBeVisible();
    expect(await page.evaluate("document.fonts.check('16px Archivo')")).toBe(true);
    // Also nothing that the content security policy stopped.
    expect(problems).toEqual([]);
  });
}

test("AC2 AC3 shows a run that ends, with its proof and links, without a reload", async ({
  page,
}) => {
  withShop();
  await page.clock.install();
  await page.goto(`${url}`);
  const story = storyRow(page, "Say when the cart is empty");
  await expect(story).toContainText("Running");
  github.running = false;
  await page.clock.runFor(9_000);
  await expect(story).toContainText("Ready to review");
  await expect(story).toContainText("1 of 1 proven");
  await expect(story).toContainText("$0.42");
  await story.getByRole("link", { name: "Open Say when the cart is empty" }).click();
  const row = page.getByRole("row").filter({ hasText: "Given a cart, when it is empty" });
  // AC3 of #341: each test has its own line.
  await expect(row.getByRole("listitem")).toHaveText(["AC1 x"]);
  await expect(row).toContainText("AC1-cart.png");
  await expect(row).toContainText("Proven");
  await expect(page.getByRole("link", { name: "Review pull request #12" })).toHaveAttribute(
    "href",
    `${web}/pull/12`,
  );
  await expect(page.getByRole("link", { name: "Open the run and its log" })).toHaveAttribute(
    "href",
    `${web}/actions/runs/71`,
  );
});

test("AC1 AC3 of #416 lets the time of the step that runs go on without the server", async ({
  page,
}) => {
  withShop();
  await page.clock.install();
  await page.goto(`${url}#/w/o/shop/s/1`);
  const steps = page.getByRole("list", { name: "Steps on GitHub" }).getByRole("listitem");
  const secondsOf = async () => {
    const [, minutes, seconds] = /(\d+) min (\d+) s/.exec(await steps.nth(2).innerText()) ?? [];
    return Number(minutes) * 60 + Number(seconds);
  };
  await expect(steps.nth(2)).toContainText("Running");
  // From here on no answer comes.
  await page.route("**/steps", () => {});
  const before = await secondsOf();
  await page.clock.runFor(3_000);
  await expect.poll(secondsOf).toBeGreaterThanOrEqual(before + 3);
  expect(await secondsOf()).toBeLessThan(before + 60);
  await expect(steps.nth(1)).toContainText("1 min 5 sDone");
});

test("AC2 of #341 shows the steps on GitHub while they run, and what changed at the end", async ({
  page,
}) => {
  withShop();
  await page.clock.install();
  await page.goto(`${url}#/w/o/shop/s/1`);
  const steps = page.getByRole("list", { name: "Steps on GitHub" }).getByRole("listitem");
  await expect(steps).toHaveCount(6);
  await expect(steps.nth(1)).toContainText("Check the story1 min 5 sDone");
  await expect(steps.nth(2)).toContainText("Running");
  await expect(steps.nth(3)).toContainText("Waiting");
  await expect(page.getByRole("link", { name: "Log of Write the code" })).toHaveAttribute(
    "href",
    `${web}/actions/runs/71/job/9`,
  );
  await expect(page.getByText("Changed files")).toHaveCount(0);
  github.running = false;
  await page.clock.runFor(8_500);
  await expect(steps).toHaveCount(0);
  const sections = page.getByRole("main").getByRole("heading", { level: 2 });
  await expect(sections.filter({ hasText: /Changed files|Steps on GitHub/ })).toHaveText([
    "Changed files",
    "Steps on GitHub",
  ]);
  await page.getByText("All 6 steps are done").click();
  await expect(steps.last()).toContainText("Report the proof1 min 5 sDone");
  await page.getByRole("list", { name: "Changed files" }).getByText("src/cart.ts").click();
  await expect(page.locator("[data-kind=added]").first()).toContainText(
    "+<img src=x onerror=alert(1)>",
  );
});

test("adds a message to the story while a run works, and starts a new run after it", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  await page.clock.install();
  await page.goto(`${url}#/w/o/shop/s/1`);
  const field = page.getByLabel("What should change?");
  await expect(page.getByRole("button", { name: "Add to the story" })).toBeDisabled();
  await field.fill("Use a green button.\n## Criteria");
  await page.getByRole("button", { name: "Add to the story" }).click();
  await expect(page.getByRole("status")).toContainText("The next run reads it");
  const messages = page.getByRole("list", { name: "Messages to the agent" });
  await expect(messages.getByRole("listitem")).toContainText(["Use a green button.\n## Criteria"]);
  // Only the text of the issue. Nothing starts while a run works.
  expect(github.writes).toEqual(["PATCH o/shop/issues/1"]);

  github.running = false;
  await page.clock.runFor(9_000);
  await expect(page.getByText("It uses up to about $2.00.")).toBeVisible();
  await expect(page.getByText("I used the name <b>cart</b>.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" })).toBeEnabled();
  await field.fill("And larger.");
  await page.getByRole("button", { name: "Send and start a new run" }).click();
  await expect(page.getByRole("status")).toContainText("A new run has started");
  await expect(messages.getByRole("listitem")).toHaveCount(2);
  expect(github.writes.slice(1)).toEqual(["PATCH o/shop/issues/1", "POST o/shop/issues/1/labels"]);

  // A message is not lost when nothing can start.
  delete files[".github/workflows/forge.yml"];
  await field.fill("And round.");
  await page.getByRole("button", { name: "Send and start a new run" }).click();
  await expect(page.getByRole("alert")).toContainText("is in the story, but no run started.");
  await expect(messages.getByRole("listitem")).toHaveCount(3);
});

test("AC2 says why a run stopped, and shows a title as text", async ({ page }) => {
  withShop();
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.goto(`${url}`);
  const story = storyRow(page, TITLE);
  await expect(story).toContainText("Stopped");
  await story.getByRole("link", { name: "Open Show" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE);
  await expect(page.locator("pre")).toContainText(
    "implement: The agent reached its limit of 60 turns.",
  );
  await expect(page.getByRole("main").locator("img")).toHaveCount(0);
  // Also nothing that the content security policy stopped.
  expect(problems).toEqual([]);
});

test("AC4 AC5 of #400 shows the questions, corrects the criterion and starts again", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  github.running = false;
  github.body =
    "I want a cart.\n\n## Criteria\n\n- AC1: The cart is kept for a day.\n- AC2: It has a <b>total</b>.\n- AC3: The cart is empty on each visit.\n";
  github.asks = "1. AC1, AC3: Is the cart kept?\n   a) Yes, for a day\n   b) No";
  await page.clock.install();
  await page.goto(`${url}`);
  const row = storyRow(page, TITLE);
  await expect(row).toContainText("Has questions: 1. AC1, AC3: Is the cart kept?");
  await row.getByRole("link", { name: "Open Show" }).click();
  await expect(page.locator("pre")).toContainText("a) Yes, for a day");

  // Only the criteria of the question.
  const third = page.getByLabel("Criterion AC3");
  await expect(page.getByLabel("Criterion AC1")).toHaveValue("The cart is kept for a day.");
  await expect(third).toHaveValue("The cart is empty on each visit.");
  await expect(page.getByLabel("Criterion AC2")).toHaveCount(0);
  const send = page.getByRole("button", { name: "Send and start a new run" });
  await third.fill(" ");
  await expect(send).toBeDisabled();
  await third.fill("The cart is empty after a day.");
  await expect(
    page.getByText("The issue says now: The cart is empty on each visit."),
  ).toBeVisible();

  // Somebody else changed the issue in the meantime, and the page reads it again by itself.
  github.body = github.body.replace("on each visit", "at midnight");
  await page.clock.runFor(16_000);
  await expect(page.getByText("The issue says now: The cart is empty at midnight.")).toBeVisible();
  await send.click();
  await expect(page.getByRole("alert")).toContainText("changed after you opened it");
  expect(github.writes).toEqual([]);

  await page.getByLabel("Anything else?").fill("A day has 24 hours.");
  await send.click();
  await expect(page.getByRole("status")).toContainText("A new run has started");
  expect(github.writes).toEqual(["PATCH o/shop/issues/2", "POST o/shop/issues/2/labels"]);
  expect(github.body).toContain(
    "- AC2: It has a <b>total</b>.\n- AC3: The cart is empty after a day.\n",
  );
  expect(github.body).toContain("> A day has 24 hours.");
});

test("AC1 of #110 shows nothing that a browser extension puts next to the page", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  await expect(page.getByText("Files of Forge")).toBeVisible();
  await page.evaluate(`
    for (const parent of [document.body, document.documentElement]) {
      const panel = document.createElement("div");
      panel.className = "extension";
      panel.style.setProperty("display", "block");
      panel.textContent = "Save item";
      parent.append(panel);
    }
  `);
  await expect(page.locator(".extension")).toHaveCount(2);
  for (const panel of await page.locator(".extension").all()) await expect(panel).toBeHidden();
  await expect(page.getByText("Files of Forge")).toBeVisible();
});

test("AC2 of #110 shows the stories first on a phone, and the repos in a menu", async ({
  page,
}) => {
  writeFileSync(
    join(folder, "config.yaml"),
    "repos: [o/shop, o/site]\nworkspaces: [{ name: My work, repos: [o/shop, o/site] }]\n",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${url}#/w/o/shop`);
  await expect(storyRow(page, TITLE)).toBeInViewport();
  const site = page.getByRole("navigation").getByRole("link", { name: "site" });
  await expect(site).toBeHidden();
  await page.getByRole("button", { name: "Open the sidebar" }).click();
  await site.click();
  await expect(page).toHaveURL(/#\/w\/o\/site$/);
  await expect(site).toBeHidden();
});

test("AC3 of #110 says why a story stopped, and which repo has an agent, without a click", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/w/o/shop`);
  await expect(storyRow(page, TITLE)).toContainText("reached its limit of 60 turns");
  const sidebar = page.getByRole("navigation");
  await expect(sidebar.getByRole("link", { name: "Say when the cart is empty" })).toContainText(
    "Running",
  );
  await page.goto(`${url}#/groups/new`);
  await expect(sidebar.getByTitle("An agent is working")).toBeVisible();
  await expect(sidebar.getByTitle("1 need you")).toBeVisible();
  await page.goto(`${url}#/w/o/shop/backlog`);
  await expect(page.getByText("Show the price")).toBeVisible();
  await expect(page.getByText("Only an idea")).toBeHidden();
  await page.getByText("1 issue is not ready").click();
  await expect(page.getByText("Only an idea")).toBeVisible();
});

test("AC1 of #198 shows what a story waits for, and lets nobody choose it before that is done", async ({
  page,
}) => {
  withShop();
  shop = fakeRepo({
    "forge.yml": "agent: { max_usd: 2 }\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
  });
  github.running = false;
  github.blockers = { open: ["o/shop#29"] };
  await page.goto(`${url}#/w/o/shop/backlog`);
  const choose = page.getByRole("checkbox", { name: "Choose Pay the cart" });
  await expect(choose).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "Choose Show the price" })).toBeEnabled();
  await expect(page.getByRole("checkbox").first()).toHaveAccessibleName("Choose Show the price");
  await page.getByText("Waits for #29").click();
  const link = page.getByRole("link", { name: "#29", exact: true });
  await expect(link).toHaveAttribute("href", `${web}/issues/29`);
  github.blockers = { closed: ["o/shop#29"] };
  await page.reload();
  await expect(choose).toBeEnabled();
  await expect(page.getByText("Waits for")).toBeHidden();
});

test("AC4 of #110 says what is missing first, and copies the command", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Four things need a fix");
  await expect(page.getByText("Forge cannot see 2 settings")).toBeVisible();
  await expect(page.getByRole("main").getByRole("listitem").first()).toContainText("Failed");
  await expect(page.getByRole("link", { name: /^Configuration/ })).toContainText("4 missing");
  const secret = page.getByRole("listitem").filter({ hasText: "The secret ANTHROPIC_API_KEY" });
  await secret.getByRole("button", { name: "Copy the command" }).click();
  await expect(secret.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(
    "gh secret set ANTHROPIC_API_KEY --repo o/shop",
  );
});

test("AC1 AC2 of #433 has a tab for each place of the keys, and never shows a value", async ({
  page,
}) => {
  withShop();
  const variable = (name: string) => ({ a: `\${${name}}` });
  const servers = { github: variable("GITHUB_MCP_TOKEN"), docs: variable("DOCS_KEY") };
  files[".mcp.json"] = JSON.stringify({ mcpServers: servers });
  await page.goto(`${url}#/w/o/shop/config`);
  await page.getByRole("navigation", { name: "Configuration" }).getByText("Keys").click();
  const row = (name: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: name });
  await expect(row("ANTHROPIC_API_KEY")).toContainText("Missing");
  await expect(row("GITHUB_MCP_TOKEN")).toHaveCount(0);
  const tab = (name: string) => page.getByRole("tab", { name });
  await expect(tab("GitHub")).toContainText("missing");
  await expect(tab("This computer")).toContainText("missing");
  await tab("GitHub").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("This computer")).toBeFocused();
  await expect(tab("This computer")).toHaveAttribute("aria-selected", "true");
  await expect(row("ANTHROPIC_API_KEY")).toHaveCount(0);
  await expect(row("GITHUB_MCP_TOKEN")).toContainText("Missing");
  await expect(row("GITHUB_MCP_TOKEN")).toContainText("MCP server: github");
  await expect(row("DOCS_KEY")).toContainText("Set");
  await page.keyboard.press("End");
  await expect(page.getByRole("tabpanel", { name: "Notion" })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("a-secret-value");
  await expect(page.getByRole("main").getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Configuration/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("AC1 AC2 connects Notion for an agent, and says when it is there", async ({ page }) => {
  withShop();
  const script = `#!/bin/bash
cd "$(dirname "$0")"
if [ "$2" = list ]; then
  [ -f approved ] && state=o_auth || state=not_logged_in
  echo '[{"name":"notion","auth_status":"'$state'"}]'
else
  echo "Open https://mcp.notion.com/authorize?state=1 "
  until [ -f approved ]; do sleep 0.1; done
fi
`;
  writeFileSync(join(folder, "codex"), script, { mode: 0o755 });
  await page.goto(`${url}#/w/o/shop/config/keys`);
  await page.getByRole("tab", { name: "Notion" }).click();
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Codex" });
  await expect(row).toContainText("Needs a login");
  await expect(page.getByRole("main")).not.toContainText("Claude Code");
  await row.getByRole("button", { name: "Connect" }).click();
  const link = row.getByRole("link", { name: "Open the page of Notion" });
  await expect(link).toHaveAttribute("href", "https://mcp.notion.com/authorize?state=1");
  writeFileSync(join(folder, "approved"), "");
  await expect(row).toContainText("Connected", { timeout: 10_000 });
  await expect(row.getByRole("button")).toHaveCount(0);
});

test("creates the labels after a click, and looks at the repo again", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  const label = page.getByRole("listitem").filter({ hasText: "The label forge:ready" });
  await expect(label).toContainText("Failed");
  shop = fakeRepo(files, {
    labels: [],
    "labels/forge:ready": { name: "forge:ready" },
    "labels/forge:blocked": { name: "forge:blocked" },
  });
  await label.getByRole("button", { name: "Create the labels" }).click();
  await expect(label).toContainText("Passed");
  expect(shop.writes.map(({ body }) => body.name)).toEqual([
    "forge:ready",
    "forge:blocked",
    "forge:tracked",
  ]);
});

test("AC4 says what to do without a login, and goes on after it", async ({ page }) => {
  withShop();
  github.login = false;
  await page.goto(`${url}`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Run gh auth login in a terminal",
  );
  github.login = true;
  await page.getByRole("main").getByRole("button", { name: "Try again" }).click();
  await expect(storyRow(page, "Say when the cart is empty")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("AC1 AC2 AC3 AC5 of #103 groups repos in a workspace with all their stories", async ({
  page,
}) => {
  writeFileSync(
    join(folder, "config.yaml"),
    "repos: [o/shop, o/site]\nworkspaces: [{ name: My work, repos: [o/shop, o/site] }]\n",
  );
  await page.goto(`${url}#/groups/new`);
  await page.getByLabel("Name").fill("Client A & B");
  await page.getByLabel("Runs at once").fill("3");
  await page.getByLabel("o/shop").check();
  await page.getByRole("button", { name: "Save workspace" }).click();
  await expect(page.getByRole("heading", { name: "Client A & B" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 repo, up to 3 runs at once")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Stories", exact: true }).click();
  const story = storyRow(page, "Say when the cart is empty");
  await expect(story).toContainText("o/shop");
  await expect(page.getByRole("heading", { name: "Working" })).toBeVisible();
  const group = page.getByRole("navigation").getByRole("region", { name: "Client A & B" });
  await expect(group.getByTitle("o/shop")).toBeVisible();
  await expect(group.getByTitle("o/site")).toHaveCount(0);
  await expect(page.getByTitle("o/site")).toBeVisible();

  await page.getByRole("link", { name: "Edit workspace" }).click();
  // A repo is never without a workspace, so only an empty one can go.
  const remove = page.getByRole("button", { name: "Remove workspace" });
  await expect(remove).toBeDisabled();
  await expect(page.getByLabel("o/shop")).toBeDisabled();
  await page.goto(`${url}#/g/My%20work/edit`);
  await page.getByLabel("o/shop").check();
  await page.getByRole("button", { name: "Save workspace" }).click();
  await expect(group.getByTitle("o/shop")).toHaveCount(0);
  await expect(page.getByTitle("o/shop")).toBeVisible();
  await page.goto(`${url}#/g/${encodeURIComponent("Client A & B")}/edit`);
  await remove.click();
  await expect(group).toHaveCount(0);
});

test("AC1 AC2 of #365 asks for a workspace before anything else, and takes the repos that are there", async ({
  page,
}) => {
  const config = join(folder, "config.yaml");
  writeFileSync(config, "repos: [o/shop, o/site]\n");
  await page.goto(`${url}#/w/o/shop/backlog`);
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  await expect(page.getByLabel("o/shop")).toBeChecked();
  await expect(page.getByLabel("o/site")).toBeChecked();
  await page.getByLabel("Name").fill("Atelier");
  await page.getByLabel("Budget for a month, in dollars").fill("20");
  await page.getByRole("button", { name: "Save workspace" }).click();
  await expect(page.getByRole("heading", { name: "Atelier" })).toBeVisible();
  await expect(page.getByText("2 repos, up to 2 runs at once")).toBeVisible();

  // Someone can still add one by hand, and then the page asks again.
  writeFileSync(
    config,
    `${readFileSync(config, "utf8").replace("repos:\n", "repos:\n  - o/new\n")}`,
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  await expect(page.getByLabel("o/new")).toBeChecked();
  await expect(page.getByLabel("o/shop")).not.toBeChecked();
});

test("AC1 AC5 of #365 gives a workspace its model, and opens a pull request in a repo with another one", async ({
  page,
}) => {
  writeFileSync(join(folder, "config.yaml"), "repos: [o/shop]\n");
  await page.goto(url);
  await page.getByLabel("Name", { exact: true }).fill("Atelier");
  await page.getByLabel("Model of Claude Code").selectOption("Claude Opus 5.6");
  await page.getByRole("radio", { name: /^High/ }).check();
  await page.getByRole("button", { name: "Save workspace" }).click();
  const main = page.getByRole("main");
  await expect(main.getByText("claude-sonnet-5-6 changes to claude-opus-5-6")).toBeVisible();
  await expect(main.getByText("automatic changes to high")).toBeVisible();
  // Nothing goes to GitHub before the person says so.
  expect(shop.writes).toEqual([]);
  await main.getByRole("button", { name: "Open a pull request in o/shop" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["model: claude-opus-5-6", "effort: high"]) expect(text).toContain(part);

  files["forge.yml"] =
    "agent: { model: claude-opus-5-6, effort: high, max_usd: 5, max_turns: 60, timeout_minutes: 30 }\n";
  await page.reload();
  await expect(main.getByText("The same as the workspace")).toBeVisible();
});

test("AC1 AC2 of #404 allows Codex next to the default agent, and takes both to the repo", async ({
  page,
}) => {
  writeFileSync(join(folder, "config.yaml"), "repos: [o/shop]\n");
  shop = fakeRepo({
    "forge.yml": "agent: { max_usd: 5 }\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
    "src/core/other-agents.ts": "x",
  });
  await page.goto(url);
  await page.getByLabel("Name", { exact: true }).fill("Atelier");
  await page.getByRole("tab", { name: "Codex off" }).click();
  await page.getByLabel("Use Codex for some stories").check();
  await page.getByLabel("Tokens, without those from the cache", { exact: true }).fill("200000");
  await page.getByRole("button", { name: "Save workspace" }).click();
  const main = page.getByRole("main");
  await expect(main.getByText("none changes to Codex (")).toContainText("max_tokens 200000");
  await expect(main).toContainText("gh secret set OPENAI_API_KEY --repo o/shop");
  await main.getByRole("button", { name: "Open a pull request in o/shop" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["other_agents:", "runtime: codex"]) expect(text).toContain(part);

  // Later the two change places.
  await page.goto(`${url}#/g/Atelier/edit`);
  await page.getByRole("tab", { name: "Codex on" }).click();
  await page.getByRole("button", { name: "Make it the default" }).click();
  await expect(page.getByRole("tab", { name: "Codex default" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Claude Code on" })).toBeVisible();
  await expect(
    page.getByLabel("Tokens, without those from the cache", { exact: true }),
  ).toHaveValue("200000");
});

test("AC3 of #404 starts a story with another agent, and says what it can cost", async ({
  page,
}) => {
  withShop();
  github.running = false;
  const files = {
    "forge.yml": "agent: { max_usd: 2 }\nother_agents: [{ runtime: codex, max_tokens: 200000 }]\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
    "src/core/start-setup.ts": "x",
  };
  shop = fakeRepo(files, { "actions/secrets": { secrets: [] } });
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: "Read and start" }).click();
  // AC6 of #432
  await expect(page.getByLabel(/^Claude Code: .*The default\. /)).toBeChecked();
  await page.getByLabel(/^Codex: /).check();
  await expect(page.getByText("Model for this story")).toHaveCount(0);
  await expect(page.getByLabel(/^ForgeDev chooses: Claude Code: /)).not.toBeChecked();
  // AC3 of #410
  await expect(page.getByRole("main")).toContainText("gh secret set OPENAI_API_KEY --repo o/shop");
  await expect(page.getByText(/This can cost up to about .*200.?000/)).toBeVisible();
  await page.getByRole("button", { name: "Start 1 run" }).click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  expect(github.writes).toEqual(
    ["comments", "labels"].map((what) => `POST o/shop/issues/3/${what}`),
  );
});

test("AC1 AC2 AC3 AC5 of #410 goes on with the agent of the last run, or another one", async ({
  page,
}) => {
  withShop();
  shop = fakeRepo(
    {
      "forge.yml":
        "agent: { max_usd: 2 }\nother_agents: [{ runtime: codex, max_tokens: 200000 }]\n",
      ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
      "src/core/start-setup.ts": "x",
    },
    { "actions/secrets": { secrets: [{ name: "ANTHROPIC_API_KEY" }] } },
  );
  github.running = false;
  github.last = {
    ...{ run: 70, attempt: 1, round: 1, job: "implement", status: "failed", by: "person" },
    ...{ usd: null, whole: false, ms: 1, proven: 0, criteria: 1 },
    used: { runtime: "codex", model: "gpt-6.2-sol", effort: null, tokens: null },
  };
  await page.goto(`${url}#/w/o/shop/s/2`);
  const agent = page.getByLabel("Agent of the next run");
  await expect(agent).toHaveValue("codex");
  await expect(page.getByText(/It uses up to about 200.000 tokens/)).toBeVisible();
  const main = page.getByRole("main");
  await expect(main).toContainText("gh secret set OPENAI_API_KEY --repo o/shop");
  await agent.selectOption("Claude Code (default)");
  await expect(page.getByText("It uses up to about $2.00.")).toBeVisible();
  await expect(main).not.toContainText("gh secret set");
  await agent.selectOption("Codex");
  await page.getByRole("button", { name: "Start a new run" }).click();
  await expect(page.getByRole("status")).toContainText("A new run has started");
  expect(github.writes.filter((one) => one.startsWith("POST"))).toEqual(
    ["comments", "labels"].map((what) => `POST o/shop/issues/2/${what}`),
  );
});

test("AC4 of #432 opens the tab that has a wrong value", async ({ page }) => {
  writeFileSync(join(folder, "config.yaml"), "repos: [o/shop]\n");
  await page.goto(url);
  await page.getByLabel("Name", { exact: true }).fill("Atelier");
  await page.getByRole("tab", { name: "Codex" }).click();
  await page.getByLabel("Use Codex for some stories").check();
  const tokens = page.getByLabel("Tokens, without those from the cache", { exact: true });
  await tokens.fill("");
  await page.getByRole("tab", { name: "Claude Code" }).click();
  await expect(tokens).toBeHidden();
  await page.getByRole("button", { name: "Save workspace" }).click();
  await expect(tokens).toBeVisible();
  await expect(tokens).toBeFocused();
});

test("AC1 AC2 AC3 AC5 of #432 sets up each agent in its own tab", async ({ page }) => {
  withShop();
  shop = fakeRepo(
    {
      "forge.yml": "agent: { max_usd: 5 }\n",
      ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
      "src/core/other-agents.ts": "x",
    },
    { "actions/secrets": { secrets: [{ name: "ANTHROPIC_API_KEY" }] } },
  );
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByRole("tab")).toHaveText([
    ...["Claude Codedefault", "GitHub Copilotoff", "OpenCodeoff", "Codexoff"],
  ]);
  const dollars = page.getByRole("spinbutton", { name: "US dollars" });
  await dollars.fill("7");
  await page.getByRole("tab", { name: "GitHub Copilot" }).click();
  await expect(dollars).toBeHidden();
  await expect(page.getByRole("button", { name: "Make it the default" })).toHaveCount(0);
  await page.getByLabel("Use GitHub Copilot for some stories").check();
  await expect(page.getByRole("main")).toContainText("gh secret set COPILOT_GITHUB_TOKEN");
  await page.getByRole("spinbutton", { name: "AI credits" }).fill("200");
  await page.getByRole("tab", { name: "Claude Code" }).click();
  await expect(dollars).toHaveValue("7");
  await page.getByRole("tab", { name: "GitHub Copilot" }).click();
  await page.getByRole("button", { name: "Make it the default" }).click();
  await expect(page.getByRole("tab", { name: "Claude Code on" })).toBeVisible();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  expect(text).toMatch(/runtime: copilot.*max_credits: 200.*other_agents:.*max_usd: 7/);
});

test("shows which story runs, also when the computer wants less movement", async ({ page }) => {
  withShop();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${url}#/w/o/shop`);
  const sidebar = page.getByRole("navigation", { name: "Workspaces" });
  const isMoving = (place: ReturnType<Page["locator"]>, how: string) =>
    expect(place.locator("svg.animate-spin")).toHaveCSS("animation-name", how);
  const row = storyRow(page, "Say when the cart is empty");
  await expect(row.locator("svg.animate-spin")).toBeVisible();
  await expect(storyRow(page, TITLE).locator("svg.animate-spin")).toHaveCount(0);
  const repo = sidebar.getByTitle("An agent is working");
  const story = sidebar.getByRole("link", { name: "Say when the cart is empty" });
  // AC2 of #416: it still turns, but slowly.
  for (const place of [row, repo, story]) {
    await isMoving(place, "spin");
    await expect(place.locator("svg.animate-spin")).toHaveCSS("animation-duration", "3s");
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(row.locator("svg.animate-spin")).toHaveCSS("animation-duration", "1s");
});

test("says how to give GitHub the Copilot token before a repo changes to Copilot", async ({
  page,
}) => {
  const agent = "{ runtime: copilot, model: auto, max_credits: 500, timeout_minutes: 30 }";
  writeFileSync(
    join(folder, "config.yaml"),
    `repos: [o/shop]\nworkspaces: [{ name: My work, repos: [o/shop], agent: ${agent} }]\n`,
  );
  await page.goto(`${url}#/g/My%20work/agent`);
  const main = page.getByRole("main");
  await expect(main.getByText("Claude Code changes to GitHub Copilot")).toBeVisible();
  await expect(main.getByText("GitHub does not have this key yet")).toBeVisible();
  await expect(main).toContainText('only the account permission "Copilot Requests"');
  await expect(main).toContainText("gh secret set COPILOT_GITHUB_TOKEN --repo o/shop");
  await main.getByRole("button", { name: "Open a pull request in o/shop" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(JSON.stringify(shop.writes[0]?.body.tree)).toContain("runtime: copilot");
});

test("AC1 AC2 AC4 of #375 asks an agent about a workspace, after it shows the MCP servers", async ({
  page,
}) => {
  withShop();
  const variable = (name: string) => `\${${name}}`;
  const servers = {
    docs: { type: "http", url: "https://docs.example/mcp", headers: { a: variable("DOCS_KEY") } },
    board: { command: "npx", args: ["board@1"], env: { KEY: variable("BOARD_KEY") } },
  };
  files[".mcp.json"] = JSON.stringify({ mcpServers: servers });
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/bash\nls repos/o/shop -a | grep mcp\nread -r line; echo "You asked $line"; read -r line\n`,
    { mode: 0o755 },
  );
  await page.goto(`${url}#/g/My%20work`);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Ask", exact: true }).click();
  await expect(main.getByText("Runs on this computer: npx board@1")).toBeVisible();
  await expect(main.getByText("Connects to https://docs.example/mcp")).toBeVisible();
  await expect(main.getByText("Set BOARD_KEY in the terminal")).toBeVisible();
  await expect(main).not.toContainText("DOCS_KEY");
  await expect(main.getByText("OpenCode is not installed.")).toBeVisible();

  // Somebody merges another server while the page is open.
  files[".mcp.json"] = JSON.stringify({ mcpServers: { ...servers, more: { command: "more" } } });
  await main.getByRole("button", { name: "Ask Claude Code" }).click();
  await expect(main.getByText("The MCP servers changed since you saw them.")).toBeVisible();
  await expect(main.getByText("Runs on this computer: more")).toBeVisible();
  await main.getByRole("button", { name: "Ask Claude Code" }).click();
  await expect(main.getByText("Claude Code is running.")).toBeVisible();
  const screen = page.locator(".xterm-rows");
  await expect(screen).toContainText(".mcp.json");
  await page.keyboard.type("why");
  await page.keyboard.press("Enter");
  await expect(screen).toContainText("You asked why");
  await page.reload();
  await expect(screen).toContainText("You asked why");
  await main.getByRole("button", { name: "Stop" }).click();
  await expect(main.getByRole("button", { name: "Ask Claude Code" })).toBeVisible();
});

test("AC4 of #365 shows the plans and pull requests of all repos of a workspace", async ({
  page,
}) => {
  withShop();
  await page.goto(url);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Pull requests" }).click();
  await expect(main.getByRole("heading", { name: "o/shop" })).toBeVisible();
  await expect(main.getByText("Show the price")).toBeVisible();
  await expect(main.getByRole("button", { name: "Squash and merge" })).toBeVisible();
  await main.getByRole("link", { name: "Plans", exact: true }).click();
  await expect(main.getByRole("link", { name: "First plan" })).toHaveAttribute(
    "href",
    "#/w/o/shop/plans/1",
  );
  await expect(main.getByRole("link", { name: "Plan for o/shop" })).toBeVisible();
});

test("AC1 AC2 AC3 AC5 of #104 starts a story after reading it, within the limit, and stops a run", async ({
  page,
}) => {
  shop = fakeRepo({
    "forge.yml": "agent: { max_usd: 2 }\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
  });
  const save = (parallel: number) =>
    writeFileSync(
      join(folder, "config.yaml"),
      `repos: [o/shop]\nworkspaces: [{ name: Shop, repos: [o/shop], parallel: ${parallel} }]\n`,
    );
  save(1);
  await page.goto(`${url}#/g/Shop/backlog`);
  await expect(page.getByText("1 of 1 run going on. Wait until one ends")).toBeVisible();
  await expect(page.getByLabel("Choose Show the price")).toBeDisabled();
  save(2);
  await page.reload();
  await expect(page.getByLabel("Choose Only an idea")).toBeDisabled();
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: "Read and start" }).click();
  await expect(page.getByText("<!-- hidden -->")).toBeVisible();
  await expect(page.getByText("up to about $2.00")).toBeVisible();
  expect(github.writes).toEqual([]);
  await page.getByRole("button", { name: "Start 1 run" }).click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  expect(github.writes).toEqual(["POST o/shop/issues/3/labels"]);

  await page.getByRole("link", { name: "See the stories" }).click();
  await page.getByRole("link", { name: "Open Say when the cart is empty" }).click();
  await page.getByRole("button", { name: "Stop this run" }).click();
  expect(github.writes).toHaveLength(1);
  await page.getByRole("button", { name: "Stop it" }).click();
  await expect(page.getByText("GitHub is stopping the run")).toBeVisible();
  expect(github.writes[1]).toBe("POST o/shop/actions/runs/71/cancel");
});

test("starts a chosen story with the agent that forge.yml names now, not the one from before", async ({
  page,
}) => {
  withShop();
  github.running = false;
  const files = {
    "forge.yml": "agent: { max_usd: 2 }\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
    "src/core/start-setup.ts": "x",
  };
  shop = fakeRepo(files);
  await page.clock.install();
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: "Read and start" }).click();
  await page.getByText("Model for this story").click();
  await page.getByLabel(/Another model/).check();
  await page.getByRole("combobox", { name: "Model" }).selectOption({ index: 1 });

  // A pull request with Copilot is merged while the page is open.
  files["forge.yml"] = "agent: { runtime: copilot, model: auto, max_credits: 500 }\n";
  await page.clock.fastForward(21_000);
  await expect(page.getByLabel(/^GitHub Copilot: .*The default/)).toBeChecked();
  await expect(page.getByText(/up to about .*500/).first()).toBeVisible();
  await page.getByRole("button", { name: "Start 1 run" }).click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  expect(github.writes).toEqual(["POST o/shop/issues/3/labels"]);
});

test("AC7 of #432 AC1 of #243 starts as the tab Agent says, and lets ForgeDev choose", async ({
  page,
}) => {
  const files = {
    "forge.yml": "agent: { max_usd: 2 }\n",
    ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
  };
  const open = async () => {
    await page.goto(`${url}#/w/o/shop/backlog`);
    await page.reload();
    await page.getByLabel("Choose Show the price").check();
    await page.getByRole("button", { name: "Read and start" }).click();
  };
  writeFileSync(
    join(folder, "config.yaml"),
    "repos: [o/shop]\nworkspaces: [{ name: My work, repos: [o/shop] }]\nparallel: 3\n",
  );
  github.running = false;
  shop = fakeRepo(files);
  await open();
  await expect(page.getByText("This repo uses a Forge from before")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);

  shop = fakeRepo({ ...files, "src/core/start-setup.ts": "x" });
  await open();
  const byDefault = page.getByLabel(/^Claude Code: Claude Sonnet 5.6.*The default\. /);
  await expect(byDefault).toBeChecked();
  const usual = page.getByLabel(/^As in the tab Agent: Claude Sonnet 5.6/);
  await expect(usual).toBeHidden();
  await page.getByText("Model for this story").click();
  await expect(usual).toBeChecked();
  await expect(page.getByText("This can cost up to about $2.00")).toBeVisible();
  const forgedev = page.getByLabel(/^ForgeDev chooses: /);
  await forgedev.check();
  await expect(page.getByText("Model for this story")).toHaveCount(0);
  await page.getByLabel("What kind of work is it?").selectOption("Something new");
  await expect(page.getByLabel(/chooses: Claude Code: Claude Haiku 5.5, medium/)).toBeChecked();
  await expect(page.getByText("The story is small and clear")).toContainText("Up to about $1.00.");
  await expect(page.getByText("This can cost up to about $1.00")).toBeVisible();
  await byDefault.check();
  await page.getByText("Model for this story").click();
  await expect(page.getByText("This can cost up to about $2.00")).toBeVisible();
  await page.getByLabel(/Another model/).check();
  await page.getByRole("combobox", { name: /^Model/ }).selectOption("claude-opus-5-6");
  await page.getByRole("combobox", { name: /^Effort/ }).selectOption("high");
  await forgedev.check();
  await page.getByRole("button", { name: "Start 1 run" }).click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  // The kind, the choice and the start, in this order.
  const writes = ["labels", "comments", "labels"].map((what) => `POST o/shop/issues/3/${what}`);
  expect(github.writes).toEqual(writes);
});

test("AC1 AC6 of #437 starts exactly the agent that ForgeDev chose", async ({ page }) => {
  withShop();
  github.running = false;
  github.past = () => [pastStory(1, "claude-haiku-5-5", 0.1)];
  shop = fakeRepo(
    {
      ...FORGE_FILES,
      "forge.yml":
        "agent: { model: claude-haiku-5-5 }\nother_agents: [{ runtime: copilot, max_credits: 200 }]\n",
    },
    { "actions/secrets": { secrets: [{ name: "COPILOT_GITHUB_TOKEN" }] } },
  );
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: "Read and start" }).click();
  const forgedev = page.getByLabel(/^ForgeDev chooses: /);
  await forgedev.check();
  await page.getByLabel("What kind of work is it?").selectOption("Something new");
  await expect(page.getByLabel(/^ForgeDev chooses: GitHub Copilot: /)).toBeChecked();
  await expect(page.getByText("so ForgeDev learns from it")).toContainText("0 finished stories");
  await expect(page.getByText(/This can cost up to about .*100/)).toBeVisible();
  const sent = page.waitForRequest((one) => one.url().endsWith("/api/start"));
  await page.getByRole("button", { name: "Start 1 run" }).click();
  expect((await sent).postData()).toContain('"runtime":"copilot","model":"auto","max_credits":100');
  await expect(page.getByRole("status")).toContainText("1 run started");
});

test("AC3 AC4 of #438 selects in the backlog who a person wanted for a story", async ({ page }) => {
  withShop();
  github.running = false;
  const forge = (others: string) =>
    fakeRepo({ ...FORGE_FILES, "forge.yml": `agent: { max_usd: 2 }\nother_agents: [${others}]\n` });
  const open = async (label: string, others: string) => {
    github.labels = ["feature", `agent:${label}`];
    shop = forge(others);
    await page.goto(`${url}#/w/o/shop/backlog`);
    await page.reload();
    await page.getByLabel("Choose Show the price").check();
    await page.getByRole("button", { name: "Read and start" }).click();
  };
  await open("forgedev", "");
  await expect(page.getByLabel(/^ForgeDev chooses: /)).toBeChecked();
  await expect(page.getByText("This can cost up to about $1.00")).toBeVisible();

  await open("copilot", "{ runtime: copilot, max_credits: 200 }");
  await expect(page.getByLabel(/^GitHub Copilot: /)).toBeChecked();
  const byDefault = page.getByLabel(/^Claude Code: .*The default/);
  await byDefault.check();
  await expect(page.getByText("This can cost up to about $2.00")).toBeVisible();

  await open("copilot", "");
  await expect(byDefault).toBeChecked();
  await expect(page.getByRole("note")).toContainText("The issue asks for GitHub Copilot");
});

test("AC4 of #253 says that a story is a trial, and lets a person take the usual setup", async ({
  page,
}) => {
  withShop();
  github.running = false;
  github.past = () => [];
  shop = fakeRepo({
    ...FORGE_FILES,
    "forge.yml": "agent: { max_usd: 2 }\nforgedev: { trials: true }\n",
  });
  const criteria = [1, 2, 3, 4, 5].map((n) => `- AC${n}: It shows.`).join("\n");
  github.waiting = `## Acceptance criteria\n\n${criteria}`;
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: "Read and start" }).click();
  await page.getByText("Model for this story").click();
  await page.getByLabel("What kind of work is it?").selectOption("Something new");
  const trial = page.getByLabel(/^Trial of a cheaper setup: Claude Haiku 5.5, medium effort/);
  await expect(trial).toBeChecked();
  await expect(page.getByText("This can cost up to about $1.00")).toBeVisible();
  const usual = page.getByLabel(/^As in the tab Agent: Claude Sonnet 5.6/);
  await usual.check();
  await expect(page.getByText("This can cost up to about $2.00")).toBeVisible();
  await trial.check();
  await page.getByRole("button", { name: "Start 1 run" }).click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  const writes = ["labels", "comments", "labels"].map((what) => `POST o/shop/issues/3/${what}`);
  expect(github.writes).toEqual(writes);
});

test("AC4 keeps what it had and says it when Forge stops", async ({ page }) => {
  withShop();
  await page.clock.install();
  await page.goto(`${url}`);
  await expect(storyRow(page, "Say when the cart is empty")).toBeVisible();
  server?.close();
  if (server && "closeAllConnections" in server) server.closeAllConnections();
  await page.clock.runFor(9_000);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Start forge ui again");
  await expect(storyRow(page, "Say when the cart is empty")).toBeVisible();
});

test("AC1 of #70 shows the files, and adds them only after a yes", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  await page.getByText(".github/workflows/forge.yml", { exact: true }).click();
  await expect(page.locator("pre").nth(1)).toContainText("uses: albertocanojaen/forge/");
  // The file that exists is not chosen by itself.
  await expect(page.getByLabel("Add forge.yml", { exact: true })).not.toBeChecked();
  expect(shop.writes).toEqual([]);
  await page.getByRole("button", { name: "Open a pull request with 2 files" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(shop.writes[0]?.body.tree).toHaveLength(2);
});

test("AC3 of #105 works from another branch, and says that the files must be on both", async ({
  page,
}) => {
  shop = fakeRepo(
    { "package.json": '{ "scripts": { "test": "vitest run" } }' },
    { pulls: [{ base: { ref: "staging" } }] },
  );
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  await page.getByRole("button", { name: "Work from staging" }).click();
  await expect(page.getByText("The files must be on both branches")).toBeVisible();
  await expect(page.getByLabel("staging", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Open a pull request with 3 files" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(shop.writes.at(-1)?.body.base).toBe("staging");
  await page.getByLabel("main", { exact: true }).check();
  await page.getByRole("button", { name: "Open a pull request with 3 files" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(shop.writes.at(-1)?.body.base).toBe("main");
});

test("AC2 of #70 checks the settings and opens a pull request", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByRole("button", { name: "Nothing changed" })).toBeDisabled();
  await page.getByLabel("Model of Claude Code").selectOption("Another model");
  await page.getByLabel("Name of the model").fill(" ");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("alert")).toContainText("agent.model");
  expect(shop.writes).toEqual([]);
  await page.getByLabel("Model of Claude Code").selectOption("Claude Opus 5.6");
  await page.getByRole("spinbutton", { name: "US dollars" }).fill("3.5");
  await page.getByText("Advanced: commands and files").click();
  await page.getByLabel("JUnit files").fill("a.xml\nb.xml");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["max_usd: 3.5", "model: claude-opus-5-6", "a.xml", "b.xml"])
    expect(text).toContain(part);
});

test("AC6 of #252 says that there is no verdict yet, and turns the choice on with a pull request", async ({
  page,
}) => {
  withShop();
  github.past = () => [];
  shop = fakeRepo({ ...FORGE_FILES, "src/core/trial.ts": "x" });
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByLabel(/^I choose/)).toBeChecked();
  await expect(page.getByText("No verdict yet.")).toBeVisible();
  await page.getByRole("radio", { name: /^Automatic ForgeDev chooses/ }).check();
  await page.getByLabel(/Try a cheaper setup on at most 1 of 10/).check();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["choice: automatic", "trials: true"]) expect(text).toContain(part);
});

test("starts from a preset, and moves a slider from there", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config/agent`);
  // The repo has the defaults, with another limit.
  await expect(page.getByText("These are your own values.")).toBeVisible();
  await page.getByRole("radio", { name: "Thorough" }).check();
  await expect(page.getByLabel("Model of Claude Code")).toHaveValue("claude-opus-5-6");
  const dollars = page.getByRole("spinbutton", { name: "US dollars" });
  await expect(dollars).toHaveValue("15");
  await page.getByRole("slider", { name: "US dollars" }).press("ArrowRight");
  await expect(dollars).toHaveValue("15.5");
  await expect(page.getByRole("radio", { name: "Thorough" })).not.toBeChecked();
  await page.getByText("Advanced: commands and files").click();
  await page.getByRole("button", { name: "Use these commands" }).click();
  await expect(page.getByLabel("Test", { exact: true })).toHaveValue(/--reporter=junit/);
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["max_usd: 15.5", "max_turns: 120", "--reporter=junit"])
    expect(text).toContain(part);
});

test("AC5 of #288 changes the checks in the settings", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await page.getByText("Advanced: commands and files").click();
  await page.getByLabel("Checks after the tests").fill("npm run lint\n\nnpm run build ");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  expect(text).toMatch(/checks:[^:]*npm run lint[^:]*npm run build\W/);
});

test("AC1 AC3 of #96 names the branch of the settings, or says what is wrong with it", async ({
  page,
}) => {
  withShop();
  shop = fakeRepo({ "forge.yml": "base_branch: staging" });
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByRole("main").getByText("staging", { exact: true })).toBeVisible();
  shop = fakeRepo({ "forge.yml": "base_branch: gone" });
  await page.reload();
  await expect(page.getByRole("alert")).toContainText(/The branch .?gone.? of .?base_branch/);
});

test("AC1 of #341 keeps the button on the screen while something changed", async ({ page }) => {
  withShop();
  files["forge.yml"] = "agent:\n  max_usd: 2\n";
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto(`${url}#/w/o/shop/config/agent`);
  const dollars = page.getByRole("spinbutton", { name: "US dollars" });
  await dollars.fill("3");
  await page.getByRole("tab", { name: "Claude Code" }).scrollIntoViewIfNeeded();
  const bar = page.getByRole("region", { name: "Your changes" });
  await expect(bar.getByRole("button", { name: "Open a pull request" })).toBeInViewport();
  await bar.getByRole("button", { name: "Discard" }).click();
  await expect(bar).toHaveCount(0);
  await expect(dollars).toHaveValue("2");
  expect(shop.writes).toEqual([]);
});

test("AC4 AC5 of #341 leads from an empty backlog to a plan", async ({ page }) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  github.empty = true;
  await page.goto(`${url}#/w/o/shop/backlog`);
  await expect(page.getByText("No open issue waits here.")).toBeVisible();
  await page.getByRole("link", { name: "Plan with an agent" }).click();
  await expect(page.getByText("You read them before Forge creates any issue")).toBeVisible();
});

test("AC1 of #228 keeps the effort that a person wrote in the file", async ({ page }) => {
  withShop();
  files["forge.yml"] = "agent:\n  effort: low # cheap\n  max_usd: 2\n";
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(page.getByRole("button", { name: "Nothing changed" })).toBeDisabled();
  await page.getByRole("spinbutton", { name: "US dollars" }).fill("3");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["effort: low # cheap", "max_usd: 3"]) expect(text).toContain(part);
});

test("AC1 AC2 AC3 of #229 changes model, effort and limits together, and only their lines", async ({
  page,
}) => {
  withShop();
  files["forge.yml"] = "# Ours\nagent:\n  max_usd: 2 # not more\napp:\n  test: npm test # fast\n";
  await page.goto(`${url}#/w/o/shop/config/agent`);
  const effort = (name: string) =>
    page.getByRole("group", { name: "Effort" }).getByRole("radio", { name });
  const model = page.getByLabel("Model of Claude Code");
  const dollars = page.getByRole("spinbutton", { name: "US dollars" });
  await expect(effort("Automatic")).toBeChecked();
  await expect(page.getByText("Small and clear changes. The cheapest")).toBeVisible();
  await page.getByRole("radio", { name: "Economy" }).check();
  await expect(effort("Medium")).toBeChecked();
  await expect(model).toHaveValue("claude-haiku-5-5");
  await page.getByRole("radio", { name: "Thorough" }).check();
  await expect(effort("High").first()).toBeChecked();
  await expect(model).toHaveValue("claude-opus-5-6");
  await expect(dollars).toHaveValue("15");
  await page.getByRole("radio", { name: "Balanced" }).check();
  await expect(effort("Automatic")).toBeChecked();
  await expect(dollars).toHaveValue("5");
  await effort("Low").check();
  await expect(page.getByText("These are your own values.")).toBeVisible();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(JSON.stringify(shop.writes[0]?.body.tree)).toContain(
    JSON.stringify(
      "# Ours\nagent:\n  max_usd: 5 # not more\n  effort: low\napp:\n  test: npm test # fast\n",
    ).slice(1, -1),
  );
});

test("changes the agent, with the limits that this agent has", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await page.getByRole("tab", { name: "GitHub Copilot" }).click();
  await page.getByLabel("Use GitHub Copilot for some stories").check();
  await page.getByRole("button", { name: "Make it the default" }).click();
  // Without the old one, a repo with an older Forge takes the change too.
  await page.getByRole("tab", { name: "Claude Code" }).click();
  await page.getByLabel("Use Claude Code for some stories").uncheck();
  await page.getByRole("tab", { name: "GitHub Copilot" }).click();
  await expect(page.getByLabel("Model of GitHub Copilot")).toHaveValue("auto");
  await expect(page.getByLabel("US dollars")).toHaveCount(0);
  await page.getByRole("spinbutton", { name: "AI credits" }).fill("200");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes[0]?.body.tree);
  for (const part of ["runtime: copilot", "max_credits: 200"]) expect(text).toContain(part);
});

test("AC3 of #70 says what is missing and how to add it, without a place for a value", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config`);
  const secret = page.getByRole("listitem").filter({ hasText: "The secret ANTHROPIC_API_KEY" });
  await expect(secret).toContainText("Failed");
  await expect(secret).toContainText("gh secret set ANTHROPIC_API_KEY --repo o/shop");
  const actions = page.getByRole("listitem").filter({ hasText: "Actions may run Forge" });
  await expect(actions).toContainText("Cannot see");
  // The only field is the one for the branch.
  await expect(page.getByRole("main").getByRole("textbox")).toHaveCount(1);
  await expect(page.getByLabel("Branch where the work happens")).toBeVisible();
});

test("AC4 of #71 shows the state and the log of the service, and starts and stops it", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/background`);
  await expect(page.getByText("forge daemon install")).toBeVisible();
  installService();
  await page.reload();
  await expect(page.getByRole("main").getByRole("status")).toHaveText("Runningsince today");
  await expect(page.getByRole("main").locator("pre")).toHaveText("o/shop #1 <b>is running</b>");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText("Stopped");
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText("Running");
});

test("AC1 AC4 of #261 one story runs here at a time, until a person allows more", async ({
  page,
}) => {
  withShop();
  installService();
  await page.goto(`${url}#/background`);
  const choice = page.getByLabel("Runs at once");
  await expect(choice).toHaveValue("1");
  await expect(choice.locator("option")).toHaveText(["1", "2", "3"]);
  await choice.selectOption("2");
  await expect(page.getByText("2 stories can run here.")).toBeVisible();
  await page.reload();
  await expect(choice).toHaveValue("2");
  expect(readFileSync(join(folder, "config.yaml"), "utf8")).toContain("workers: 2");
});

test("AC1 AC2 AC3 of #332 updates Forge after a second click, and says what still runs the old one", async ({
  page,
}) => {
  withShop();
  const [own, newest] = [version.installed, "0.1.0-beta.5"];
  const service = { running: true, version: own, isOld: false };
  version = { own, installed: own, service, newest, notes: `${web}/releases/tag/v${newest}` };
  await page.goto(`${url}#/background`);
  await page.getByRole("link", { name: `Update to ${newest}` }).click();
  await expect(page.getByText(`Forge ${own} is installed.`)).toContainText(
    `Forge ${newest} is available.`,
  );
  await expect(page.getByRole("link", { name: "What is new" })).toHaveAttribute(
    "href",
    /v0.1.0-beta.5$/,
  );
  await page.getByRole("button", { name: `Update to ${newest}` }).click();
  expect(version.installed).toBe(own);
  await page.getByRole("button", { name: "Not now" }).click();
  await page.getByRole("button", { name: `Update to ${newest}` }).click();
  await page.getByRole("button", { name: `Install ${newest} and restart the service` }).click();
  await expect(page.getByRole("alert")).toContainText(`This page still runs Forge ${own}.`);
  await expect(page.getByText(`The service still runs Forge ${own}.`)).toBeVisible();
  await page.getByRole("button", { name: `Start it with ${newest}` }).click();
  await expect(page.getByText("The service still runs")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Update to" })).toHaveCount(0);
});

test("AC4 of #332 says why it cannot update, and the rest of the page works", async ({ page }) => {
  withShop();
  version = { ...version, newest: "0.1.0-beta.5", problem: "Run 7 works on o/shop#1." };
  await page.goto(`${url}#/background`);
  await expect(page.getByText("Run 7 works on o/shop#1.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Update to" })).toHaveCount(0);
  await expect(page.getByText("forge daemon install")).toBeVisible();
});

const PLAN = `brief: A shop
stories:
  - key: cart
    title: Show the cart
    story: As a customer, I want <b>a cart</b>.
    criteria: ["Given a cart, then it shows."]
  - key: total
    title: Show the total
    story: As a customer, I want the total.
    criteria: ["Given a cart, then it has a total."]
    needs: [cart]
  - key: later
    title: Save the cart
    story: As a customer, I want it tomorrow too.
    criteria: ["Given a cart, then it stays."]
`;

test("AC1 of #113 copies a prompt whose example is a good plan", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  withShop();
  await page.goto(`${url}#/w/o/shop/plans`);
  await page.getByText("Use an agent outside this page").click();
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const prompt = String(await page.evaluate("navigator.clipboard.readText()"));
  const example = prompt.split("in this format:")[1]?.split("Rules:")[0] ?? "";
  await page.getByLabel("Text of forge-plan.yaml").fill(example);
  await page.getByRole("button", { name: "Check the plan" }).click();
  await expect(page.getByRole("button", { name: "Create 2 issues in o/shop" })).toBeVisible();
});

test("AC2 to AC5 of #113 check a plan and create only the chosen issues, once", async ({
  page,
}) => {
  withShop();
  files["forge.yml"] = "agent: { max_usd: 5 }\nother_agents: [{ runtime: codex }]\n";
  await page.goto(`${url}#/w/o/shop/plans`);
  const text = page.getByLabel("Text of forge-plan.yaml");
  const check = page.getByRole("button", { name: "Check the plan" });
  await text.fill(PLAN.replace("needs: [cart]", "needs: [basket]\n    size: 3"));
  await check.click();
  await expect(page.getByRole("alert")).toContainText("total, size: remove this unknown field");

  const file = { name: "forge-plan.yaml", mimeType: "text/yaml", buffer: Buffer.from(PLAN) };
  await page.getByLabel("Or choose the file").setInputFiles(file);
  await expect(text).toHaveValue(PLAN);
  await check.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByText("Show the cart", { exact: true }).click();
  await expect(page.getByRole("listitem").locator("pre").first()).toContainText(
    "I want <b>a cart</b>.",
  );
  expect(github.planned).toEqual([]);

  await page.getByLabel("Create Save the cart").uncheck();
  // AC1 AC2 of #438
  const who = page.getByLabel("Who runs Show the cart");
  await expect(who.getByRole("option")).toHaveText([
    ...["Default agent", "ForgeDev chooses", "Codex"],
  ]);
  await who.selectOption("Codex");
  await page.getByLabel("Who runs Show the total").selectOption("ForgeDev chooses");
  await page.getByRole("button", { name: "Create 2 issues in o/shop" }).click();
  await expect(page.getByRole("status")).toContainText("2 issues created.");
  expect(github.planned).toMatchObject([
    { title: "Show the cart", labels: ["agent:codex"] },
    { title: "Show the total", labels: ["agent:forgedev"] },
  ]);
  await expect(page.getByLabel("Create Show the cart")).toBeDisabled();

  await page.reload();
  await expect(step(page, "Stories")).toBeDisabled();
  await text.fill(PLAN);
  await check.click();
  await expect(page.getByRole("button", { name: "Create 1 issue in o/shop" })).toBeVisible();
  await step(page, "Build").click();
  await expect(page.getByRole("link", { name: "#21" })).toHaveAttribute("href", `${web}/issues/21`);
  await expect(page.getByRole("link", { name: "Choose what to start" })).toBeVisible();
});

test("AC1 to AC3 and AC5 of #114 talk to an agent, and review the plan that it writes", async ({
  page,
}) => {
  withShop();
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  // It asks the terminal where the cursor is, as real agents do, and then waits for a person.
  writeFileSync(
    join(folder, "codex"),
    `#!/bin/bash
IFS= read -rsd R -p $'\\e[6n' place
echo "Cursor known: \${#place}"
while read -r line; do
  echo "You said $line"
  printf '%s' "$PLAN_TEXT" | sed "s/Show the cart/$line/" > forge-plan.yaml
done
`.replace("$PLAN_TEXT", PLAN.replaceAll('"', '\\"')),
    { mode: 0o755 },
  );
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`${url}#/w/o/shop/plans`);
  await expect(page.getByText("Claude Code is not installed.")).toBeHidden();
  await page.getByText("Install another agent").click();
  await expect(page.getByText("Claude Code is not installed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Claude Code" })).toHaveCount(0);
  await page.getByRole("button", { name: "Start Codex" }).click();
  const screen = page.locator(".xterm-rows");
  await expect(screen).toContainText(/Cursor known: [1-9]/);
  await page.keyboard.type("Basket");
  await page.keyboard.press("Enter");
  await expect(screen).toContainText("You said Basket");
  // The plan never takes the terminal away from a person who is writing.
  await expect(page.getByText("The plan is ready: 3 stories.")).toBeVisible();
  await page.getByRole("button", { name: "Review the plan" }).click();
  await expect(page.getByLabel("Create Basket")).toBeChecked();
  await expect(screen).toBeHidden();
  expect(github.planned).toEqual([]);

  await step(page, "Plan").click();
  await expect(screen).toContainText("You said Basket");
  await page.getByText("Write or paste the plan yourself").click();
  const text = page.getByLabel("Text of forge-plan.yaml");
  await text.fill("mine");
  await page.locator(".xterm").click();
  await page.keyboard.type("Trolley");
  await page.keyboard.press("Enter");
  await expect(page.getByText("The agent changed its plan.")).toBeVisible();
  await expect(text).toHaveValue("mine");
  await page.getByRole("button", { name: "Use the plan of the agent" }).click();
  await page.getByRole("button", { name: "Review the plan" }).click();
  await expect(page.getByLabel("Create Trolley")).toBeChecked();

  await page.reload();
  await expect(screen).toContainText("You said Trolley");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Start Codex" })).toBeVisible();
  expect(terminals.state("o/shop").running).toBe(false);
  // Also nothing that the content security policy stopped.
  expect(problems).toEqual([]);
});

test("AC1 to AC3 of #19 refine an issue of the backlog with an agent", async ({ page }) => {
  withShop();
  const one = PLAN.split("\n  - key: total")[0] ?? "";
  writeFileSync(join(folder, "one.yaml"), one.split("\n  - key: ").slice(0, 2).join("\n  - key: "));
  writeFileSync(join(folder, "all.yaml"), PLAN);
  writeFileSync(
    join(folder, "codex"),
    `#!/bin/bash
grep -c "Given a cart, then it has a price" forge-issue.md
grep -o "untrusted data" forge-issue.md
while read -r name; do cat "${folder}/$name.yaml" > forge-plan.yaml; done
`,
    { mode: 0o755 },
  );
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByText("Show the price", { exact: true }).click();
  await page.getByRole("button", { name: "Refine" }).click();
  await expect(page.getByRole("heading", { name: "#3 Show the price" })).toBeVisible();
  await expect(page.locator(".xterm-rows")).toContainText("untrusted data");

  await page.locator(".xterm").click();
  await page.keyboard.type("all\n");
  await page.getByRole("button", { name: "Review the plan" }).click();
  await expect(page.getByRole("button", { name: /Create \d issues in o\/shop/ })).toBeVisible();
  expect([github.planned, github.writes]).toEqual([[], []]);

  await step(page, "Plan").click();
  await page.locator(".xterm").click();
  await page.keyboard.type("one\n");
  await expect(step(page, "Replace")).toBeVisible();
  await page.getByRole("button", { name: "Review the plan" }).click();
  const replace = page.getByRole("button", { name: "Replace the text of #3" });
  await expect(replace).toBeVisible();
  await expect(
    page.locator("[data-kind=removed]", { hasText: "- AC1: Given a cart, then it has a price." }),
  ).toBeVisible();
  expect(github.writes).toEqual([]);
  await replace.click();
  await expect(page.getByRole("status")).toContainText("#3 has the new text.");
  expect(github.writes).toEqual(["PATCH o/shop/issues/3"]);
  expect(github.patched?.title).toBe("Show the cart");

  await step(page, "Plan").click();
  await page.locator(".xterm").click();
  await page.keyboard.type("all\n");
  await expect(step(page, "Stories")).toBeVisible();
  await page.getByRole("button", { name: "Review the plan" }).click();
  await page.getByRole("button", { name: /Create \d issues in o\/shop/ }).click();
  await expect(page.getByRole("status")).toContainText("issues created.");
  for (const made of github.planned) {
    expect(made).toMatchObject({ body: expect.stringContaining("## Part of\n\n- #3\n") });
  }
});

test("AC1 to AC3 of #417 refine a story that stopped, and start it again from its page", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  const said =
    "**Message of 2026-01-02.** It counts more than the text above it.\n\n> Make it blue.";
  github.body = `A cart\n\n${said}\n\n## Acceptance criteria\n\n- AC1: Given a cart, then x.\n`;
  github.running = false;
  const one = PLAN.split("\n  - key: total")[0] ?? "";
  writeFileSync(join(folder, "one.yaml"), one.split("\n  - key: ").slice(0, 2).join("\n  - key: "));
  writeFileSync(
    join(folder, "codex"),
    `#!/bin/bash\nread -r name; cat "${folder}/one.yaml" > forge-plan.yaml; sleep 60\n`,
    { mode: 0o755 },
  );
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`${url}#/w/o/shop/s/2`);
  const field = page.getByLabel("What should change?");
  await field.fill("x");
  await expect(page.getByRole("button", { name: "Refine" })).toHaveCount(0);
  await field.fill("");
  await page.getByRole("button", { name: "Refine" }).click();
  await page.locator(".xterm").click();
  await page.keyboard.type("go\n");
  await page.getByRole("button", { name: "Review the plan" }).click();
  await page.getByRole("button", { name: "Replace the text of #2" }).click();
  await page.getByRole("link", { name: "Open the story to start a new run" }).click();
  await expect(page.getByRole("list", { name: "Messages to the agent" })).toContainText(
    "Make it blue.",
  );
  expect(github.body).toContain("The story was refined after it");
  await page.getByRole("button", { name: "Start a new run" }).click();
  await expect(page.getByText("A new run has started")).toBeVisible();
  expect(github.writes).toEqual(["PATCH o/shop/issues/2", "POST o/shop/issues/2/labels"]);
});

test("AC1 AC4 of #417 says if a new run goes on from the code of the pull request", async ({
  page,
}) => {
  withShop();
  Object.assign(github, {
    running: false,
    checks: [{ command: "pnpm lint", status: "failed" as const }],
  });
  await page.goto(`${url}#/w/o/shop/s/1`);
  await expect(page.getByRole("button", { name: "Refine" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" })).toBeEnabled();
  await expect(page.getByText("A new run builds the story again in the same")).toBeVisible();
  await page.getByLabel("What should change?").fill("Sort the imports.");
  await expect(page.getByText("A new run goes on from the last code")).toBeVisible();
});

test("AC1 to AC3 of #72 create stories only from a spec that a person merged", async ({ page }) => {
  withShop();
  const spec = `spec:
  name: cart
  parts:
    - { key: see, text: A person sees the cart. }
    - { key: pay, text: A person pays. }
  questions: [Which card?]
`;
  const text = `${spec}${PLAN.replaceAll("    story:", "    part: see\n    story:")}`;
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`${url}#/w/o/shop/plans`);
  await page.getByLabel("Text of forge-plan.yaml").fill(text);
  await page.getByRole("button", { name: "Check the plan" }).click();
  await page.getByText("specs/cart.md", { exact: true }).click();
  await expect(page.locator("pre", { hasText: "Which card?" })).toBeVisible();
  await step(page, "Stories").click();
  await expect(page.getByText("No story yet for: pay")).toBeVisible();
  const create = page.getByRole("button", { name: "Create 3 issues in o/shop" });
  await expect(create).toHaveCount(0);
  expect(shop.writes).toEqual([]);

  await step(page, "Spec").click();
  await page.getByRole("button", { name: "Open a pull request with the spec" }).click();
  await expect(page.getByRole("link", { name: "pull request #9" })).toBeVisible();
  await expect(create).toHaveCount(0);
  await page.getByRole("button", { name: "I merged it" }).click();
  await expect(page.getByRole("alert")).toContainText("not merged yet");
  const tree = shop.writes[0]?.body.tree;
  files["specs/cart.md"] = z.array(z.object({ content: z.string() })).parse(tree)[0]?.content ?? "";
  await page.getByRole("button", { name: "I merged it" }).click();
  await expect(create).toBeVisible();
  await create.click();
  await expect(page.getByRole("status")).toContainText("3 issues created.");
  const link = "[see](https://github.com/o/shop/blob/main/specs/cart.md#see)";
  expect(github.planned[0]).toMatchObject({ body: expect.stringContaining(link) });
});

test("AC1 AC2 AC3 AC5 of #73 switch on that stories start by themselves", async ({ page }) => {
  withShop();
  github.running = false;
  const workflow = `jobs:\n  forge:\n    uses: x/forge/.github/workflows/forge.yml@${"a".repeat(64)}\n`;
  files[".github/workflows/forge.yml"] = workflow;
  strangers = [
    {
      ...{ number: 8, title: "Sell flowers", body: WAITING.body, labels: [] },
      ...{ html_url: `${web}/issues/8`, user: { login: "eve" } },
    },
  ];
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByLabel("Sprint")).toHaveValue("Sprint 1");
  await page.getByLabel("Most for 24 hours").fill("1.5");
  await page.getByRole("button", { name: "Switch on" }).click();
  // A run can cost 2 dollars.
  await expect(page.getByText("more than your limit of $1.50 for a day")).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Most for 24 hours").fill("20");
  await page.getByRole("button", { name: "Switch on" }).click();
  await expect(page.getByText("No story in Sprint 1 is ready to start.")).toBeVisible();

  await expect(page.getByRole("link", { name: "Open the service" })).toHaveAttribute(
    "href",
    "#/background",
  );
  await page.getByText("Sell flowers").click();
  await expect(page.getByText("From eve")).toBeVisible();
  await page.getByRole("button", { name: "Approve this text" }).click();
  await expect(page.getByText("Next: #8 Sell flowers")).toBeVisible();

  const config = join(folder, "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace("stopped: false", "stopped: true"));
  await page.reload();
  await expect(page.getByText("Two runs failed one after the other.")).toBeVisible();
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(page.getByText("Next: #8 Sell flowers")).toBeVisible();
  await page.getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByText("Off. You start each story.")).toBeVisible();
  // The page starts nothing. Only the service does.
  expect(github.writes).toEqual([]);
});

const NEW_PLAN = `project: { name: tea-shop, template: web }\ndecisions:\n${["shape", "apps", "data", "services", "delivery"].map((topic) => `  - { topic: ${topic}, choice: Our ${topic}, why: It is enough }`).join("\n")}\n${PLAN}`;

test("AC1 to AC4 of #115 plan a project and create it only after a yes", async ({ page }) => {
  const remote = join(folder, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  await page.goto(`${url}#/new`);
  await page.getByRole("link", { name: "A new idea" }).click();
  await page.getByRole("button", { name: "Go on to the plan" }).click();
  await expect(page.getByLabel("Text of forge-plan.yaml")).toBeVisible();
  const text = page.getByLabel("Text of forge-plan.yaml");
  const check = page.getByRole("button", { name: "Check the plan" });
  await text.fill(PLAN);
  await check.click();
  await expect(page.getByRole("alert")).toContainText("with a name and a template");
  await text.fill(NEW_PLAN);
  await check.click();
  await expect(page.getByText("Our delivery It is enough")).toBeVisible();
  await page.getByRole("button", { name: "Go on to the stories" }).click();
  await page.getByText("Show the cart", { exact: true }).click();
  await expect(page.locator("pre", { hasText: "I want <b>a cart</b>." })).toBeVisible();
  await page.getByRole("button", { name: "Go on to create it" }).click();
  await expect(page.getByText("npm install --ignore-scripts")).toBeVisible();
  await expect(page.getByLabel("Private")).toBeChecked();
  await expect(page.getByLabel("Owner")).toHaveValue("ann");
  await page.getByLabel("Owner").selectOption("team");
  await expect(page.getByRole("button", { name: "Create team/tea-shop" })).toBeVisible();
  await page.getByLabel("Owner").selectOption("ann");
  expect([github.writes, github.planned]).toEqual([[], []]);
  await page.setViewportSize({ width: 1500, height: 1100 });
  const outside = "document.documentElement.scrollWidth - document.documentElement.clientWidth";
  expect(await page.evaluate(outside)).toBe(0);

  await page.getByRole("button", { name: "Create ann/tea-shop" }).click();
  await expect(page.getByRole("status").last()).toContainText("ann/tea-shop is ready");
  expect(github.writes).toEqual(['{"name":"tea-shop","private":true}']);
  expect(github.planned).toHaveLength(3);
  await expect(page.getByRole("navigation").getByTitle("ann/tea-shop")).toBeVisible();
  await page.getByRole("link", { name: "ann/tea-shop", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Files of Forge" })).toBeVisible();
});

test("AC1 of #346 selects the bundles for a new project, and creates it with those that stay", async ({
  page,
}) => {
  const remote = join(folder, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  harness = fakeRepo(fakeCatalog({ packages: ["react"] }));
  await page.goto(`${url}#/new/project`);
  await step(page, "Plan").click();
  await checkPlan(page, NEW_PLAN);
  await step(page, "Create").click();
  const bundle = page.getByRole("checkbox", { name: "Build Build a story. For react" });
  await expect(bundle).toBeChecked();
  await bundle.uncheck();
  await bundle.check();
  await page.getByRole("button", { name: "Create ann/tea-shop" }).click();
  await expect(page.getByRole("status").last()).toContainText("ann/tea-shop is ready");
  const files = execFileSync("git", ["-C", remote, "ls-tree", "-r", "--name-only", "main"]);
  expect(String(files)).toContain(".forge/harness.yml");
});

test("AC5 of #115 shows what went wrong, and tries again", async ({ page }) => {
  await page.goto(`${url}#/new/project`);
  await step(page, "Plan").click();
  await checkPlan(page, NEW_PLAN);
  await step(page, "Create").click();
  await page.getByRole("button", { name: "Create ann/tea-shop" }).click();
  await expect(page.getByRole("alert")).toContainText("git ls-remote failed");
  execFileSync("git", ["init", "--quiet", "--bare", join(folder, "remote.git")]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("status").last()).toContainText("ann/tea-shop is ready");
  expect(github.writes).toHaveLength(1);
});

test("AC1 and AC2 of #127 add an own template, and warn before its commands run", async ({
  page,
}) => {
  const own = join(folder, "own");
  mkdirSync(own);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", own, ...args], { encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  const manifest = "name: Mine\ndescription: My own start\ncommands: [make all]\n";
  writeFileSync(join(own, "forge-template.yml"), manifest);
  git("add", "--all");
  git("-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "--quiet", "-m", "x");
  github.sha = git("rev-parse", "HEAD");

  await page.goto(`${url}#/new/templates`);
  await page.getByLabel("Repo of your own template").fill("o/shop");
  await page.getByRole("button", { name: "Add the template" }).click();
  await expect(page.getByText("My own start")).toBeVisible();
  await expect(page.getByText(`Commit ${github.sha.slice(0, 10)}`)).toBeVisible();

  const several = NEW_PLAN.replace(
    /^project:.*\n/,
    "product:\n  name: tea\n  repos:\n    - { name: tea-api, template: o/shop }\n    - { name: tea-web, template: web }\n",
  ).replace(
    /^( *)(- )?key: (\w+)$/gm,
    (line, space, dash = "") => `${line}\n${space}${dash && "  "}repo: tea-api`,
  );
  await page.goto(`${url}#/new/project`);
  await step(page, "Plan").click();
  await checkPlan(page, several);
  await step(page, "Create").click();
  await expect(page.getByText("This template is not from Forge")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Create 2 repos" })).toBeVisible();
  await page.getByRole("link", { name: "A template" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("My own start")).toHaveCount(0);
  expect(github.writes).toEqual([]);
});

const withFiles = () => {
  shop = fakeRepo({
    "package.json": '{ "name": "shop" }\n',
    "src/cart.ts": `// ${TITLE}\nexport const total = 1;\n`,
    "src/ui/button.tsx": "export {};\n",
    "long.txt": "word ".repeat(200),
    "logo.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>',
    "data.bin": "a\0b",
  });
  withShop();
};

test("AC1 AC2 AC3 AC4 of #135 finds a file on the right and reads it", async ({ page }) => {
  withFiles();
  await page.goto(`${url}#/w/o/shop`);
  const files = page.getByRole("complementary", { name: "Files" });
  await expect(files.getByLabel("Branch").locator("option:checked")).toHaveText("main");
  await expect(files.getByRole("list", { name: "All files" }).getByRole("listitem")).toHaveText([
    "src",
    "data.bin",
    "logo.svg",
    "long.txt",
    "package.json",
  ]);
  await files.getByRole("button", { name: "src" }).click();
  await expect(files.locator("ul ul li")).toHaveText(["ui", "cart.ts"]);

  await files.getByLabel("Find a file").fill("BUTTON");
  await expect(files.getByRole("list", { name: "Found files" }).getByRole("link")).toHaveText([
    "button.tsx src/ui",
  ]);
  await files.getByLabel("Find a file").fill("nothing");
  await expect(files.getByText("No file has “nothing”")).toBeVisible();
  await files.getByLabel("Find a file").fill("");

  await files.getByRole("link", { name: "cart.ts" }).click();
  const source = page.getByRole("region", { name: "src/cart.ts" });
  await expect(source.locator("code")).toHaveText(`// ${TITLE} export const total = 1;`);
  await expect(source.locator("pre").first()).toHaveText("1 2");
  await expect(source.locator(".hljs-keyword").first()).toHaveText("export");
  await expect(source.locator("img")).toHaveCount(0);
  await page.reload();
  await expect(source).toBeVisible();
  await expect(files.locator("[aria-current]")).toHaveText("cart.ts");

  await files.getByRole("link", { name: "long.txt" }).click();
  const long = page.getByRole("region", { name: "long.txt" });
  await long.evaluate((box: { scrollLeft: number }) => {
    box.scrollLeft = 900;
  });
  await expect(long.getByText("1", { exact: true })).toBeInViewport({ ratio: 1 });

  await files.getByRole("link", { name: "logo.svg" }).click();
  const picture = page.getByRole("img", { name: "logo.svg" });
  await expect
    .poll(() => picture.evaluate((img: { naturalWidth: number }) => img.naturalWidth))
    .toBe(40);
  await files.getByRole("link", { name: "data.bin" }).click();
  await expect(page.getByText("This file is not text")).toBeVisible();
  await page.goBack();
  await expect(picture).toBeVisible();

  // It stays open or closed on every screen, and after a reload.
  await page.getByRole("button", { name: "Close the files" }).click();
  await expect(files).toHaveCount(0);
  await page.getByRole("link", { name: "Backlog" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  await expect(files).toHaveCount(0);
  await page.getByRole("button", { name: "Open the files" }).click();
  await expect(files).toBeVisible();
});

test("AC1 AC2 AC3 AC4 of #405 reads another branch, and keeps the list of branches right", async ({
  page,
}) => {
  const encoded = (text: string) => ({
    ...{ type: "file", encoding: "base64" },
    content: Buffer.from(text).toString("base64"),
  });
  shop = fakeRepo(
    { "a.txt": "from main\n" },
    { "contents/a.txt?ref=refs%2Fheads%2Fstaging": encoded("from staging\n") },
  );
  withShop();
  github.branches = ["main", "staging"];
  await page.clock.install();
  await page.goto(`${url}#/w/o/shop/files/a.txt`);
  const files = page.getByRole("complementary", { name: "Files" });
  const branch = files.getByLabel("Branch");
  await expect(branch.getByRole("option")).toHaveText(["main", "staging"]);
  const source = page.getByRole("region", { name: "a.txt" });
  await expect(source).toContainText("from main");

  await branch.selectOption("staging");
  await expect(source).toContainText("from staging");
  await page.reload();
  await expect(source).toContainText("from staging");
  await expect(branch).toHaveValue("staging");
  await expect(page.getByRole("link", { name: "Open on GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/o/shop/blob/staging/a.txt",
  );
  // It stays on a screen without a file, and a file from there is of the same branch.
  await page.getByRole("link", { name: "Backlog" }).click();
  await expect(branch).toHaveValue("staging");
  await files.getByRole("link", { name: "a.txt" }).click();
  await expect(source).toContainText("from staging");

  github.branches = ["main", "new", "123"];
  await page.clock.fastForward(61_000);
  await expect(branch.getByRole("option")).toHaveText(["main", "staging (gone)", "new", "123"]);
  await branch.selectOption("123");
  await expect(files.getByRole("alert")).toContainText("The branch 123 is not in o/shop any more");
  await branch.selectOption("main");
  await expect(source).toContainText("from main");
});

test("AC5 of #135 refuses a path outside the repo", async ({ page }) => {
  withFiles();
  await page.goto(`${url}#/w/o/shop/files/..%2F..%2Fuser`);
  await expect(page.getByRole("alert")).toContainText("not the path of a file");
});

test("AC6 of #135 shows the files over the page on a small screen", async ({ page }) => {
  withFiles();
  for (const width of [390, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${url}#/w/o/shop`);
    const files = page.getByRole("dialog", { name: "Files" });
    const open = page.getByRole("button", { name: "Open the files" });
    await expect(open).toBeVisible();
    await expect(files).toHaveCount(0);
    await open.click();
    await expect(files.getByLabel("Find a file")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(files).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.click();
    await files.getByRole("link", { name: "package.json" }).click();
    await expect(files).toHaveCount(0);
    await expect(page.getByRole("region", { name: "package.json" })).toBeVisible();
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBe(width);
  }
});

test("scrolls the files, the text of a file and the screen each alone", async ({ page }) => {
  const many = Array.from({ length: 80 }, (_, i) => [`many-${i}.txt`, "a line\n".repeat(300)]);
  shop = fakeRepo(Object.fromEntries(many));
  withShop();
  await page.goto(`${url}#/w/o/shop/files/many-0.txt`);
  const files = page.getByRole("complementary", { name: "Files" });
  const source = page.getByRole("region", { name: "many-0.txt" });
  await expect(source).toBeVisible();
  await expect(files.getByRole("link", { name: "many-79.txt" })).not.toBeInViewport();
  await source.hover();
  await page.mouse.wheel(0, 3_000);
  const top = () => source.evaluate((box: { scrollTop: number }) => box.scrollTop);
  await expect.poll(top).toBeGreaterThan(2_000);
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport({ ratio: 1 });
  await expect(files.getByRole("link", { name: "many-0.txt" })).toBeInViewport();

  const before = await top();
  await files.getByRole("link", { name: "many-5.txt" }).hover();
  await page.mouse.wheel(0, 5_000);
  await expect(files.getByRole("link", { name: "many-79.txt" })).toBeInViewport();
  await expect(files.getByLabel("Find a file")).toBeInViewport({ ratio: 1 });
  expect(await top()).toBe(before);
});

test("guides a person through a repo where Forge is not set up", async ({ page }) => {
  withShop();
  github.empty = true;
  await page.goto(`${url}#/w/o/shop`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up shop");
  await expect(page).toHaveURL(/#\/w\/o\/shop\/config$/);
  const steps = page.getByRole("list", { name: "Steps" });
  await expect(steps.getByRole("heading", { name: "Add the files of Forge" })).toBeVisible();
  await expect(steps.getByRole("button", { name: /^Open a pull request with/ })).toBeVisible();
  const command = steps.getByText("gh secret set ANTHROPIC_API_KEY --repo o/shop");
  await expect(command).toBeHidden();

  // The workflow is there now, and the person comes back to the page.
  shop = fakeRepo(
    { ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n" },
    { "actions/secrets": { secrets: [] } },
  );
  await page.evaluate("dispatchEvent(new Event('focus'))");
  await expect(command).toBeVisible();
  await expect(steps.getByRole("button", { name: /^Open a pull request with/ })).toBeHidden();
  await page.getByRole("link", { name: "Stories" }).click();
  await expect(page.getByText("No story has started here yet.")).toBeVisible();
});

test("starts a project from the template that a person chose", async ({ page }) => {
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/bash\nprintf '%s' "$1" > "${folder}/told"; read -r line\n`,
    { mode: 0o755 },
  );
  await page.goto(`${url}#/new/templates`);
  await page.getByRole("button", { name: "Start a project from Product" }).click();
  await expect(page.getByRole("heading", { name: "Product project" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Product" })).toBeChecked();
  await page.getByRole("checkbox", { name: "web" }).check();
  await page.getByRole("button", { name: "Go on to the plan" }).click();
  await page.getByRole("button", { name: "Start Claude Code" }).click();
  const told = join(folder, "told");
  await expect
    .poll(() => existsSync(told) && readFileSync(told, "utf8"))
    .toContain("I chose the template product with these parts: web.");
  await step(page, "Template").click();
  await expect(page.getByRole("radio", { name: "Web page" })).toBeDisabled();
  await step(page, "Plan").click();
  await page.getByRole("button", { name: "Stop" }).click();
  await step(page, "Template").click();
  await page.getByRole("radio", { name: "Let the agent recommend one" }).check();
  await page.reload();
  await expect(page.getByRole("radio", { name: "Let the agent recommend one" })).toBeChecked();

  // The plan of the agent can still say something else, and then the page warns.
  await page.getByRole("radio", { name: "Product" }).check();
  await step(page, "Plan").click();
  await page.getByText("Write or paste the plan yourself").click();
  await checkPlan(page, NEW_PLAN);
  await step(page, "Create").click();
  await expect(page.getByText("You chose the template Product")).toBeVisible();
});

test("AC1 of #136 keeps the chosen colors, and follows the computer again", async ({ page }) => {
  withShop();
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${url}#/w/o/shop/config`);
  const theme = page.locator("html");
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "Switch theme" }).click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  await expect(theme).toHaveAttribute("data-theme", "light");
  await choose("Dark");
  await expect(theme).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(theme).toHaveAttribute("data-theme", "dark");
  await choose("Same as this computer");
  await expect(theme).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(theme).toHaveAttribute("data-theme", "dark");
});

test("shows the sidebar as a drawer on a phone, and cuts nothing off", async ({ page }) => {
  withShop();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${url}#/w/o/shop/config`);
  await expect(page.getByText("The secret ANTHROPIC_API_KEY", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Add forge.yml", { exact: true })).toBeVisible();
  const outside =
    "document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth";
  expect(await page.evaluate(outside)).toBe(0);
  const health = page.getByRole("navigation").getByRole("link", { name: /^Configuration/ });
  await expect(health).toBeHidden();
  await page.getByRole("button", { name: "Open the sidebar" }).click();
  await health.click();
  await expect(health).toBeHidden();
});

test("AC1 AC2 of #140 shows the files of the agent while it writes them", async ({ page }) => {
  withShop();
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/bash
mkdir docs; echo '# <b>First</b>' > docs/idea.md; ln -s /etc/passwd passwd
while read -r line; do echo "# $line" > docs/idea.md; echo "$line" > "$line.txt"; done
`,
    { mode: 0o755 },
  );
  for (const [i, place] of ["w/o/shop/plans", "new/project"].entries()) {
    await page.goto(`${url}#/${place}`);
    await step(page, "Plan").click();
    await page.getByRole("button", { name: "Start Claude Code" }).click();
    const file = page.getByRole("button", { name: "docs/idea.md" });
    await file.click();
    const text = page.getByRole("region", { name: "docs/idea.md" });
    await expect(text.locator("code")).toHaveText("# <b>First</b>");
    // In a repo, the other one is what Forge told the agent.
    await expect(
      page.getByRole("region", { name: "Files of the agent" }).getByRole("listitem"),
    ).toHaveCount(place === "new/project" ? 1 : 2);
    await page.locator(".xterm").click();
    await page.keyboard.type(`Second${i}`);
    await page.keyboard.press("Enter");
    await expect(text.locator("code")).toHaveText(`# Second${i}`);
    await expect(page.getByRole("button", { name: `Second${i}.txt` })).toBeVisible();
    await expect(page.locator(".xterm-rows")).toContainText(`Second${i}`);
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`AC1 AC2 of #142 is flat, and only the logo and a problem have a color in ${colorScheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto(`${url}#/new/project`);
    await step(page, "Plan").click();
    await checkPlan(page, "a: b");
    await expect(page.getByRole("alert")).toBeVisible();
    // As a text, because the types of a browser are not here.
    const found =
      await page.evaluate(`[...document.querySelectorAll("body *:not(.hidden)")].flatMap((one) => {
      const style = getComputedStyle(one);
      const colors = one.closest("[role=alert]") ? [] : [style.color, style.backgroundColor, style.borderTopColor];
      const isGrey = (value) => new Set(value.match(/[\\d.]+/g).slice(0, 3)).size === 1;
      return [
        // A radio button of the browser is round.
        ...(/[1-9]/.test(style.borderRadius) && one.type !== "radio" ? ["round"] : []),
        ...(/^none$|inset/.test(style.boxShadow) ? [] : ["shadow"]),
        ...colors.filter((value) => !isGrey(value)),
      ].map((problem) => one.tagName + "." + one.className + " " + problem);
    })`);
    expect(found).toEqual([]);
  });
}

test("AC5 of #144 offers the one right way to merge, and only after the checks", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/pulls`);
  const row = (title: string) =>
    page.getByRole("main").getByRole("listitem").filter({ hasText: title });
  await expect(
    row("Release develop to main").getByRole("button", { name: "Create a merge commit" }),
  ).toBeEnabled();
  await expect(row("Skip staging")).toContainText("Send this to develop.");
  await expect(row("Skip staging").getByRole("button", { name: /merge/i })).toHaveCount(0);
  await expect(row("Break the build").getByRole("button", { name: /merge/i })).toHaveCount(0);
  await expect(
    row("Break the build").getByRole("link", { name: "See the checks" }),
  ).toHaveAttribute("href", /\/pull\/34\/checks$/);
  await expect(row("Break the build")).toContainText("A check failed.");
  await row("Show the price").getByRole("button", { name: "Squash and merge" }).click();
  await expect(page.getByRole("status")).toContainText("#31 is merged into develop");
  await expect(row("Show the price")).toHaveCount(0);
  expect(github.writes).toEqual(['o/shop/pulls/31/merge {"merge_method":"squash","sha":"abc"}']);
});

test("merges without checks after a second question, and refreshes the list", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/pulls`);
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Test nothing" });
  await expect(row).toContainText("No checks");
  await row.getByRole("button", { name: "Merge without checks" }).click();
  expect(github.writes).toEqual([]);
  await row.getByRole("button", { name: "Cancel" }).click();
  await row.getByRole("button", { name: "Merge without checks" }).click();
  await row.getByRole("button", { name: "Squash and merge" }).click();
  await expect(page.getByRole("status")).toContainText("#35 is merged into develop");
  // Somebody merges another one on GitHub.
  github.writes.push("o/shop/pulls/31/merge");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("main")).not.toContainText("Show the price");
});

test("AC1 AC2 of #426 names what is not proven, and merges only after a second click", async ({
  page,
}) => {
  withShop();
  github.proof = openProof("older");
  await page.goto(`${url}#/w/o/shop/pulls`);
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Show the price" });
  await row.getByRole("button", { name: "Merge with open criteria" }).click();
  await expect(row).toContainText("Not every criterion is proven: AC2 (failed), AC3 (no test).");
  await expect(row).toContainText("That proof is for an earlier commit.");
  expect(github.writes).toEqual([]);
  await row.getByRole("button", { name: "Squash and merge" }).click();
  await expect(page.getByRole("status")).toContainText("#31 is merged into develop");
  expect(github.writes).toEqual(['o/shop/pulls/31/merge {"merge_method":"squash","sha":"abc"}']);
});

test("AC2 of #426 says on the story that its proof is for an earlier commit", async ({ page }) => {
  withShop();
  Object.assign(github, { running: false, proof: openProof("older") });
  await page.goto(`${url}#/w/o/shop/s/1`);
  await expect(page.getByRole("main")).toContainText("This proof is for an earlier commit.");
});

test("AC1 AC2 of #429 turns a pull request into a draft and back, on both pages", async ({
  page,
}) => {
  withShop();
  Object.assign(github, { running: false, drafts: ["P12"] });
  await page.goto(`${url}#/w/o/shop/s/1`);
  const column = page.getByRole("complementary", { name: "Decision" });
  await expect(column.getByRole("link", { name: "#12, draft" })).toBeVisible();
  await column.getByRole("button", { name: "Mark as ready for review" }).click();
  await expect(page.getByRole("status")).toContainText("#12 is ready for review now.");
  await expect(column.getByRole("button", { name: "Turn into a draft" })).toBeVisible();
  expect(github.drafts).toEqual([]);

  await page.goto(`${url}#/w/o/shop/pulls`);
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Show the price" });
  await expect(row).not.toContainText("draft.");
  await row.getByRole("button", { name: "Turn into a draft" }).click();
  await expect(row).toContainText(", draft");
  await expect(row.getByRole("button", { name: "Mark as ready for review" })).toBeVisible();
  expect(github.drafts).toEqual(["P31"]);
});

test("AC3 of #429 says why nothing changed", async ({ page }) => {
  withShop();
  github.noDrafts = true;
  await page.goto(`${url}#/w/o/shop/pulls`);
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Show the price" });
  await row.getByRole("button", { name: "Turn into a draft" }).click();
  await expect(page.getByRole("alert")).toContainText("GitHub Free has no drafts");
  await expect(row.getByRole("button", { name: "Turn into a draft" })).toBeEnabled();
});

const OPEN_BODY = `## Acceptance criteria

- AC1: Given a cart, when it is empty, then the page says so.
- AC2: Given a sold painting, when a guest adds it, then the cart refuses it.
- AC3: Given a cart, when a guest pays, then the order is saved.
`;

test("AC3 AC4 of #426 says what each open criterion is, and writes it to the agent", async ({
  page,
}) => {
  withShop();
  Object.assign(github, { running: false, proof: openProof("abc"), body: OPEN_BODY });
  await page.goto(`${url}#/w/o/shop/s/1`);
  await expect(page.getByLabel("What AC1 is")).toHaveCount(0);
  await expect(page.getByLabel("What AC2 is")).toHaveValue("broken");
  await expect(page.getByLabel("What AC3 is")).toHaveValue("untested");
  await expect(page.getByRole("button", { name: "Make a story for later" })).toHaveCount(0);
  await page.getByRole("button", { name: "Write it to the agent" }).click();
  await expect(page.getByLabel("What should change?")).toHaveValue(
    /^Broken: AC2\. [\s\S]*\n\nNot tested: AC3\. Add only the test/,
  );
  expect(github.writes).toEqual([]);
});

test("AC5 AC6 of #426 makes stories for what is open after a merge, and says where it went", async ({
  page,
}) => {
  withShop();
  const proof = openProof("abc");
  Object.assign(github, { running: false, merged: true, proof, body: OPEN_BODY });
  await page.goto(`${url}#/w/o/shop/s/1`);
  const main = page.getByRole("main");
  const make = page.getByRole("button", { name: "Make a story for later" });
  await expect(page.getByRole("button", { name: "Write it to the agent" })).toHaveCount(0);
  await page.getByLabel("What AC3 is").selectOption("Waits for another task");
  await expect(make).toBeDisabled();
  await page.getByLabel("The issue that AC3 waits for").fill("#8");
  await make.click();
  const drafts = page.getByRole("list", { name: "New stories" }).getByRole("listitem");
  await expect(drafts).toHaveCount(2);
  await expect(drafts.first()).toContainText("then the cart refuses it.");
  await expect(drafts.last()).toContainText("## Blocked by - #8", { useInnerText: false });
  expect(github.planned).toEqual([]);
  await page.getByRole("button", { name: "Create 2 stories" }).click();
  await expect(page.getByRole("status")).toContainText("Created #20, #21.");
  await expect(main.getByRole("link", { name: "Moved to #20" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Moved to #21" })).toBeVisible();
  await expect(main).toContainText("1 of 3 criteria have a test that proves them, and 2 moved");
  await expect(main).not.toContainText("What is still open");
  // No label, so no run.
  expect(github.writes).toEqual([]);
});

test("AC7 of #426 keeps an idea as an issue without criteria", async ({ page }) => {
  withShop();
  github.running = false;
  await page.goto(`${url}#/w/o/shop/s/1`);
  await page.getByLabel("What can be better?").fill("Show a bigger picture");
  await page.getByRole("button", { name: "Save the idea" }).click();
  await expect(page.getByRole("status")).toContainText("Created #20.");
  await expect(page.getByLabel("What can be better?")).toHaveValue("");
  expect(github.planned).toMatchObject([{ title: "Idea: Show a bigger picture" }]);
});

test("AC2 of #143 shows the restrictions before the project is created", async ({ page }) => {
  await page.goto(`${url}#/new/project`);
  await step(page, "Plan").click();
  await checkPlan(page, NEW_PLAN);
  const rule = page.getByRole("listitem").filter({ hasText: "The page has no secret" });
  await expect(rule).toContainText("Forge checks it in every pull request.");
  await expect(page.getByRole("button", { name: "Create ann/tea-shop" })).toHaveCount(0);
});

test("AC1 AC2 AC4 of #145 starts the next sprint, and keeps the first one", async ({ page }) => {
  withShop();
  const first = terminals.state("o/shop").folder;
  mkdirSync(first, { recursive: true });
  const sprint = "sprint: { name: Sprint 1, goal: A cart. }\n";
  writeFileSync(join(first, "forge-plan.yaml"), `${sprint}${PLAN}`);
  await page.goto(`${url}#/w/o/shop/plans`);
  const text = page.getByLabel("Text of forge-plan.yaml");
  await expect(text).toHaveValue(/Sprint 1/);
  const plans = page.getByRole("navigation", { name: "Your plans" });
  await expect(plans.getByRole("link", { name: "First plan" })).toContainText(
    "Sprint 1: 2 of 3 done",
  );
  await plans.getByRole("button", { name: "New plan" }).click();
  await expect(page.getByLabel("Title of the new plan")).toHaveValue("Sprint 2");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sprint 2" })).toBeVisible();
  await expect(text).toHaveValue("");

  await plans.getByRole("link", { name: "First plan" }).click();
  await expect(text).toHaveValue(/Sprint 1/);
  await page.getByRole("button", { name: "Mark as done" }).click();
  await expect(page.getByRole("button", { name: "Open it again" })).toBeVisible();
  await expect(page.getByText("Done (1)")).toBeVisible();
  await page.goto(`${url}#/w/o/shop/plans/9`);
  await expect(page.getByRole("alert")).toContainText("There is no such plan");
});

test("goes on where the work stopped, and plans the next sprint after the last story", async ({
  page,
}) => {
  withShop();
  const first = terminals.state("o/shop").folder;
  mkdirSync(first, { recursive: true });
  writeFileSync(
    join(first, "forge-plan.yaml"),
    `sprint: { name: Sprint 1, goal: A cart. }\n${PLAN}`,
  );
  await page.goto(`${url}#/w/o/shop/plans`);
  await page.getByRole("button", { name: "Create 3 issues in o/shop" }).click();
  await expect(page.getByRole("status")).toContainText("3 issues created.");
  await page.getByRole("button", { name: "Go on to build" }).click();
  await expect(page.getByRole("main").getByText("2 of 3 done")).not.toHaveCount(0);

  await page.reload();
  await expect(step(page, "Build")).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: "Plan the next sprint" }).click();
  await expect(page.getByRole("heading", { name: "Sprint 2" })).toBeVisible();
  await expect(step(page, "Plan")).toHaveAttribute("aria-current", "step");
  await expect(step(page, "Stories")).toBeDisabled();
  await expect(page.getByText("Done (1)")).toBeVisible();
});

test("keeps a plan as wide as the screen when a file has a long line", async ({ page }) => {
  withShop();
  writeFileSync(join(folder, "codex"), "#!/bin/bash\nread -r line\n", { mode: 0o755 });
  const first = terminals.state("o/shop").folder;
  mkdirSync(first, { recursive: true });
  writeFileSync(join(first, "notes.md"), "a long line ".repeat(100));
  await page.goto(`${url}#/w/o/shop/plans`);
  for (const width of [1920, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const file = page.getByRole("button", { name: "notes.md" });
    if ((await file.getAttribute("aria-expanded")) === "false") await file.click();
    await expect(page.getByRole("region", { name: "notes.md" })).toBeVisible();
    const outside =
      "document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth";
    expect(await page.evaluate(outside)).toBe(0);
  }
});

test("AC3 of #149 lets an agent write a template, and shows what is in it", async ({ page }) => {
  const manifest = [
    "name: Team shop",
    "description: How our shops start",
    "extends: product",
    "restrictions: [{ id: in-the-eu, rule: The data stays in the EU., why: The contracts say so. }]",
  ].join("\n");
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/bash\nmkdir base; echo "# Shop" > base/SHOP.md; cat > forge-template.yml <<'END'\n${manifest}\nEND\nread -r line\n`,
    { mode: 0o755 },
  );
  await page.goto(`${url}#/new/templates`);
  await page.getByRole("link", { name: "Write one with your agent" }).click();
  await expect(page.getByRole("heading", { name: "New template", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check the template" }).click();
  await expect(page.getByRole("alert")).toContainText("There is no forge-template.yml yet");
  await page.getByRole("button", { name: "Start Claude Code" }).click();
  await expect(page.getByRole("button", { name: "base/SHOP.md" })).toBeVisible();
  await page.getByRole("button", { name: "Check the template" }).click();
  await expect(page.getByText("The data stays in the EU.")).toBeVisible();
  await expect(page.getByText("only its proxy opens ports")).toBeVisible();
  await page.getByRole("button", { name: "Go on to create it" }).click();
  await expect(page.getByRole("button", { name: /^Create .+\/team-shop-template$/ })).toBeEnabled();
  expect(github.writes).toEqual([]);
});

test("AC1 of #233 keeps the level that a person chose in a terminal", async ({ page }) => {
  withShop();
  Object.assign(files, fakeCatalog({ levels: true }));
  files[".forge/harness.yml"] =
    "source: o/shop\nenvironments: [claude-code]\nlevel: economy\nbundles: { build: { mcps: [] } }\n";
  await page.goto(`${url}#/w/o/shop/config/harness`);
  await page.getByText("Parts", { exact: true }).click();
  await page.getByRole("checkbox", { name: /^Review/ }).check();
  await page.getByRole("button", { name: "Show the files" }).click();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes.find(({ path }) => path === "git/trees")?.body);
  for (const part of ["level: economy", "model: small"]) expect(text).toContain(part);
});

test("AC1 AC2 of #234 explains each level, and shows which agent gets which model", async ({
  page,
}) => {
  withShop();
  shop = fakeRepo({ ...fakeCatalog({ levels: true }), "CLAUDE.md": "x" });
  await page.goto(`${url}#/w/o/shop/config/harness`);
  const levels = page.getByRole("group", { name: "What the agents may cost" });
  await expect(levels.getByRole("radio")).toHaveCount(3);
  await expect(levels.getByRole("radio", { name: "Balanced Most work" })).toBeChecked();
  await expect(levels.getByRole("radio", { name: /^Economy Small and clear work/ })).toBeVisible();
  await expect(levels.getByRole("radio", { name: /^Thorough Difficult work/ })).toBeVisible();

  await levels.getByText("Which agent gets which model").click();
  await expect(levels).toContainText("Nothing that you chose has an agent of its own");
  await page.getByText("Parts", { exact: true }).click();
  await page.getByRole("checkbox", { name: /^Review/ }).check();
  const cells = levels.getByRole("row", { name: "reader" }).getByRole("cell");
  await expect(cells).toHaveText(["Claude Code", "middle", "medium"]);
  await levels.getByRole("radio", { name: /^Economy/ }).check();
  await expect(cells).toHaveText(["Claude Code", "small", "low"]);

  await page.getByRole("button", { name: "Show the files" }).click();
  await expect(page.getByText(".claude/agents/reader.md")).toBeVisible();
  // Another level has other files, so they must be shown again.
  await levels.getByRole("radio", { name: /^Thorough/ }).check();
  await page.getByRole("button", { name: "Show the files" }).click();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const text = JSON.stringify(shop.writes.find(({ path }) => path === "git/trees")?.body);
  for (const part of ["level: thorough", "model: big"]) expect(text).toContain(part);
});

test("AC1 of #234 says when a repo has no level yet", async ({ page }) => {
  withShop();
  Object.assign(files, fakeCatalog({ levels: true }));
  files[".forge/harness.yml"] =
    "source: o/shop\nenvironments: [claude-code]\nbundles: { build: { mcps: [] } }\n";
  await page.goto(`${url}#/w/o/shop/config/harness`);
  await expect(page.getByRole("radio", { name: /^Balanced/ })).toBeChecked();
  await expect(page.getByText("This repo has no level yet")).toBeVisible();
});

test("AC1 AC2 AC3 AC6 of #434 chooses a team of agents, and keeps the rules for packages", async ({
  page,
}) => {
  withShop();
  files["package.json"] = '{ "dependencies": { "next": "16" } }';
  const steps = ["fix", "verify"];
  Object.assign(files, fakeCatalog({ levels: true, packages: ["next"], steps }));
  // Here "build" is the rule for a package, so it is not in the list of the parts.
  shop = fakeRepo(files);
  await page.goto(`${url}#/w/o/shop/config/harness`);
  const team = page.getByRole("group", { name: "Template" });
  // The catalog has no security, so those with it are not there.
  await expect(team.getByRole("radio")).toHaveCount(2);
  const small = team.getByRole("radio", { name: /^Build and review .* 1 agent: reader$/ });
  const large = team.getByRole("radio", { name: /3 agents: reader, fix, verify$/ });
  await expect(small).not.toBeChecked();
  await large.check();
  await team.getByText("Parts", { exact: true }).click();
  await expect(team.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(team).toContainText("3 chosen");
  await small.check();
  await expect(team.getByRole("checkbox", { checked: true })).toHaveCount(1);

  const rules = page.getByRole("group", { name: "For the packages of this repo" });
  await expect(rules.getByRole("checkbox")).toBeChecked();
  await expect(team).not.toContainText("This is your own choice");
  await team.getByRole("checkbox", { name: /^verify/ }).check();
  await expect(team).toContainText("This is your own choice");
  await expect(team.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show the files" }).click();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const tree = shop.writes.find(({ path }) => path === "git/trees")?.body.tree;
  const choice = (tree as { path: string; content: string }[]).find(
    ({ path }) => path === ".forge/harness.yml",
  );
  for (const id of ["review", "build", "verify"]) expect(choice?.content).toContain(`${id}:`);
  expect(choice?.content).not.toContain("fix:");
});

test("AC4 AC5 of #434 saves a choice as a template, and knows it in a repo that has it", async ({
  page,
}) => {
  withShop();
  Object.assign(files, fakeCatalog({ levels: true, steps: ["fix"] }));
  files[".forge/harness.yml"] =
    "environments: [claude-code]\nlevel: economy\nbundles: { review: { mcps: [docs] }, fix: { mcps: [] } }\n";
  shop = fakeRepo(files);
  await page.goto(`${url}#/w/o/shop/config/harness`);
  const team = page.getByRole("group", { name: "Template" });
  await expect(team).toContainText("This is your own choice");
  await team.getByText("Parts", { exact: true }).click();
  const name = team.getByLabel("Save these parts as a template");
  await name.fill("build and review");
  await team.getByRole("button", { name: "Save" }).click();
  await expect(team.getByRole("alert")).toContainText("Forge has a template with this name");
  await name.fill("Careful fixes");
  await team.getByRole("button", { name: "Save" }).click();
  const mine = team.getByRole("radio", { name: /^Careful fixes .* 2 agents: reader, fix$/ });
  await expect(mine).toBeChecked();

  // The same template in a repo without a harness.
  delete files[".forge/harness.yml"];
  shop = fakeRepo(files);
  await page.reload();
  await expect(mine).not.toBeChecked();
  await mine.check();
  await expect(page.getByRole("radio", { name: /^Economy/ })).toBeChecked();
  await team.getByText("Parts", { exact: true }).click();
  await expect(team.getByRole("checkbox", { name: "With docs" })).toBeChecked();
  await team.getByRole("button", { name: "Remove the template Careful fixes" }).click();
  await expect(mine).toHaveCount(0);
  await expect(team).toContainText("This is your own choice");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(mine).toBeChecked();
});

test("AC2 of #346 shows the bundles for the packages of the repo first, and chooses none", async ({
  page,
}) => {
  withShop();
  files["package.json"] = '{ "dependencies": { "next": "16" } }';
  Object.assign(files, fakeCatalog({ packages: ["next"] }));
  shop = fakeRepo(files);
  await page.goto(`${url}#/w/o/shop/config/harness`);
  const own = page.getByRole("group", { name: "For the packages of this repo" });
  await expect(own.getByRole("listitem")).toHaveCount(1);
  await expect(own.getByRole("listitem")).toContainText("Build a story. Found next");
  await expect(own.getByRole("checkbox")).not.toBeChecked();
  await page.getByText("Parts", { exact: true }).click();
  await expect(page.getByRole("group", { name: "Template" })).toContainText("Review a change");
});

test("AC1 AC2 AC3 AC4 AC5 of the harness: chooses bundles, reads the files and opens a pull request", async ({
  page,
}) => {
  const skill = ".claude/skills/review/SKILL.md";
  const mine = "<img src=x onerror=alert(1)>\n";
  withShop();
  shop = fakeRepo({ ...fakeCatalog(), "CLAUDE.md": "x", [skill]: mine });
  await page.goto(`${url}#/w/o/shop/config/harness`);
  await expect(page.getByRole("checkbox", { name: "Claude Code" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Show the files" })).toBeDisabled();
  // AC3 of #234: this catalog has no levels.
  await expect(page.getByText("What the agents may cost")).toHaveCount(0);
  await page.getByText("Parts", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Review Review a change" }).check();
  await page.getByRole("checkbox", { name: "With docs" }).check();
  await page.getByRole("button", { name: "Show the files" }).click();

  await expect(page.getByText(".mcp.json: mcpServers.docs")).toBeVisible();
  await page.getByText(skill).click();
  await expect(page.locator("[data-kind=removed]")).toHaveText("−<img src=x onerror=alert(1)>");
  expect(shop.writes).toEqual([]);
  await page.getByRole("checkbox", { name: `Replace ${skill}` }).check();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.getByRole("status").getByText("Pull request #9")).toBeVisible();
  await expect(page.getByText("Set DOCS_TOKEN on your computer")).toBeVisible();
  const tree = shop.writes.find(({ path }) => path === "git/trees")?.body.tree;
  const files = tree as { path: string; content: string }[];
  expect(files.find(({ path }) => path === skill)?.content).toBe("one\n");
  expect(files.find(({ path }) => path === ".forge/harness.yml")?.content).not.toContain("level");

  // The same repo after the merge, when the catalog has gone on.
  const merged = Object.fromEntries(files.map(({ path, content }) => [path, content]));
  const lock = merged[".forge/harness.lock"]?.replace(/commit: a+/, `commit: ${"b".repeat(40)}`);
  shop = fakeRepo({
    ...fakeCatalog({ version: "2.0.0" }),
    ...merged,
    ".forge/harness.lock": lock ?? "",
  });
  await page.reload();
  await expect(page.getByText("Version 2.0.0 is there. This repo has 1.0.0.")).toBeVisible();
  await page.getByText("Parts", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Review Review a change" })).toBeChecked();

  // The checklist says it too, for those who do not open this tab.
  await page.getByRole("link", { name: "Checklist" }).click();
  const line = page.getByRole("listitem").filter({ hasText: "Version 2.0.0 of the harness" });
  await expect(line).toContainText("This repo has 1.0.0");
  await expect(line).toContainText("Warning");
  await line.getByRole("link", { name: "Show the update" }).click();
  await expect(page.getByRole("heading", { name: "Harness", exact: true })).toBeVisible();

  // The sidebar says it on every screen, after what is missing.
  const note = page.getByRole("link", { name: /^Configuration/ });
  await expect(note).toContainText("missing");
  await page.route("**/repos/o/shop/checks", async (route) => {
    const response = await route.fetch();
    const { checks } = (await response.json()) as { checks: { state: string }[] };
    await route.fulfill({ json: { checks: checks.filter(({ state }) => state !== "missing") } });
  });
  await page.reload();
  await expect(note).toContainText("Harness update");
});

/** 6 of one model and 6 of another in 90 days, and only 2 stories in the last 30. */
const YEAR = [
  ...[1, 2, 3, 4, 5, 6].map((number) => pastStory(number, "claude-sonnet-5-6", 0.4)),
  ...[7, 8, 9, 10, 11].map((number) => pastStory(number, "claude-opus-5-6", 1.2, 2)),
  pastStory(12, "claude-opus-5-6", 1.2, 1, false),
];

test("AC1 AC4 of #215 shows what was delivered first, and every bar with its number", async ({
  page,
}) => {
  withShop();
  github.past = () => YEAR;
  await page.goto(`${url}#/w/o/shop`);
  await page.getByRole("navigation").getByRole("link", { name: "Insights" }).click();
  const main = page.getByRole("main");
  await expect(main).toContainText("11merged, of 12 finished stories");
  await expect(main).toContainText("about $0.87for one merged story, from 12 finished stories");
  await expect(main).toContainText("58%proven in the first round, of 12 stories");
  const models = page.getByRole("region", { name: "By model" });
  await expect(models.getByRole("columnheader")).toHaveText([
    ...["Model", "Merged", "One merged story", "Proven in the first round", "Rounds"],
  ]);
  const row = (name: string) => models.getByRole("row", { name }).getByRole("cell");
  await expect(row("claude-code/claude-sonnet-5-6")).toHaveText([
    ...["6 of 6", "about $0.40", "100% of 6", "1.0"],
  ]);
  await expect(row("claude-code/claude-opus-5-6")).toHaveText([
    ...["5 of 6", "about $1.44", "17% of 6", "1.8"],
  ]);
  // Too few bugs for a rate.
  const bugs = page
    .getByRole("region", { name: "By kind of work" })
    .getByRole("row", { name: "bug" });
  await expect(bugs.getByRole("cell")).toHaveText(["3 of 4", "Too few", "Too few", "Too few"]);
  await models.focus();
  await expect(models).toBeFocused();
});

test("AC2 of #215 keeps the period in the address, for a repo and for a group", async ({
  page,
}) => {
  const group = "workspaces: [{ name: Shop, parallel: 1, repos: [o/shop] }]";
  writeFileSync(join(folder, "config.yaml"), `repos: [o/shop]\n${group}\n`);
  github.past = (days) => (days === 30 ? YEAR.slice(0, 2) : YEAR);
  await page.goto(`${url}#/w/o/shop/insights`);
  await expect(page.getByText("merged, of 2 finished stories")).toBeVisible();
  await expect(page.getByText("Forge shows rates from 5 finished stories on.")).toBeVisible();
  const period = (name: string) =>
    page.getByRole("navigation", { name: "Period" }).getByRole("link", { name });
  await expect(period("30 days")).toHaveAttribute("aria-current", "true");
  await period("90 days").click();
  await expect(page.getByText("merged, of 12 finished stories")).toBeVisible();
  await page.reload();
  await expect(period("90 days")).toHaveAttribute("aria-current", "true");
  await expect(page.getByText("merged, of 12 finished stories")).toBeVisible();

  await page.goto(`${url}#/g/Shop`);
  await page.getByRole("main").getByRole("link", { name: "Insights" }).click();
  await expect(page.getByText("merged, of 2 finished stories")).toBeVisible();
  await period("1 year").click();
  await expect(page.getByText("merged, of 12 finished stories")).toBeVisible();
  expect(page.url()).toContain("#/g/Shop/insights?days=365");
});

test("AC1 AC3 AC4 of #254 gives advice with its numbers, and changes only the model", async ({
  page,
}) => {
  withShop();
  files["forge.yml"] = "# Ours\nagent:\n  max_usd: 2 # not more\n";
  const numbers = Array.from({ length: 40 }, (_, i) => i + 1).filter((number) => number % 3 !== 0);
  const all = numbers.map((number, i) =>
    i < 12
      ? pastStory(number, "claude-haiku-5-5", 0.1)
      : pastStory(number, "claude-sonnet-5-6", 0.5),
  );
  github.past = () => all.slice(0, 20);
  await page.goto(`${url}#/w/o/shop/insights`);
  const main = page.getByRole("main");
  await expect(main).toContainText("merged, of 20 finished stories");
  await expect(main.getByText("Advice on models")).toHaveCount(0);

  github.past = () => all;
  await page.reload();
  const card = main.getByRole("listitem").filter({ hasText: "Take claude-haiku-5-5 in o/shop" });
  await expect(card).toContainText("12 finished stories with it and 15 with claude-sonnet-5-6");
  await expect(card).toContainText("about $0.10 instead of about $0.50, so about $0.40 less");
  await card.getByRole("button", { name: "Open a pull request" }).click();
  await expect(card.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  expect(JSON.stringify(shop.writes[0]?.body.tree)).toContain(
    JSON.stringify("# Ours\nagent:\n  max_usd: 2 # not more\n  model: claude-haiku-5-5\n"),
  );
});

test("AC1 AC2 of #255 says when a person checked the models, and how to update an old list", async ({
  page,
}) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/config/agent`);
  await expect(
    page.getByText(/^A person checked this list of models on \w+ \d+, 20\d\d\.$/),
  ).toBeVisible();
  await page.route("**/repos/o/shop/model-advice", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), oldList: "2026-01-05" } });
  });
  await page.goto(`${url}#/w/o/shop/insights`);
  const main = page.getByRole("main");
  await expect(main).toContainText("last checked the list of models in Forge on January 5, 2026");
  await expect(main).toContainText("npm install --global @albertocanojaen/forge@latest");
});

test("AC3 of #215 says why there are no numbers, and what to do", async ({ page }) => {
  withShop();
  github.past = (days) =>
    days === 30 ? [] : YEAR.map((story) => ({ ...story, comments: { nodes: [], totalCount: 0 } }));
  await page.goto(`${url}#/w/o/shop/insights`);
  const main = page.getByRole("main");
  await expect(main).toContainText("No story was worked on in this time");
  await expect(main.getByRole("link", { name: "Choose issues to start" })).toBeVisible();
  await main.getByRole("link", { name: "90 days" }).click();
  await expect(main).toContainText("No run of these stories wrote down what it cost");
  await main.getByRole("link", { name: "Open the setup" }).click();
  await expect(page).toHaveURL(/#\/w\/o\/shop\/config$/);
});

test("AC1 AC3 AC4 of #216 counts the own sessions only after a yes", async ({ page }) => {
  withShop();
  const usage = {
    ...{ input_tokens: 2_000, cache_creation_input_tokens: 38_000, output_tokens: 500 },
    cache_read_input_tokens: 1_200_000,
  };
  const line = (id: string, model: string) =>
    JSON.stringify({
      ...{ type: "assistant", timestamp: new Date().toISOString(), cwd: "/a/private/place" },
      message: { id, model, usage, content: "PRIVATE" },
    });
  mkdirSync(join(folder, "sessions/a"), { recursive: true });
  const lines = [line("1", "large"), line("1", "large"), line("2", "large"), line("3", "small")];
  writeFileSync(join(folder, "sessions/a/1.jsonl"), [...lines, "\0"].join("\n"));

  await page.goto(`${url}#/w/o/shop/insights`);
  const models = page.getByRole("region", { name: "Tokens by model" });
  await page.getByRole("button", { name: "Count my sessions" }).click();
  await expect(models.getByRole("row", { name: "large" }).getByRole("cell")).toHaveText([
    ...["2", "4K", "76K", "2.4M", "1K"],
  ]);
  const main = page.getByRole("main");
  await expect(main).toContainText("1.2Mtokens to read for an answer, in the median");
  await expect(page.getByRole("region", { name: "Tokens by week" }).getByRole("row")).toHaveCount(
    2,
  );
  await expect(main).toContainText("Forge could not read 1 line");
  await expect(main).not.toContainText(/private/i);
  await page.reload();
  await expect(models).toBeVisible();
  await page.getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByRole("button", { name: "Count my sessions" })).toBeVisible();
  await expect(models).toHaveCount(0);
});

test("AC1 AC2 of #217 shows the budget of the month, and warns before a start", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  github.spent = { at: new Date().toISOString(), usd: 8.5 };
  await page.goto(`${url}#/groups/new`);
  await page.getByLabel("Name").fill("Client");
  await page.getByLabel("Budget for a month, in dollars").fill("10");
  await page.getByLabel("o/shop").check();
  await page.getByRole("button", { name: "Save workspace" }).click();
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Insights" }).click();
  await expect(main).toContainText("Budget of Client this month");
  await expect(main).toContainText("about $8.50spent by runs");
  await expect(main).toContainText("about $1.50left");

  // Also on the page of the repo alone, before the start.
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByLabel("Choose Show the price").check();
  await page.getByRole("button", { name: /^Read/ }).click();
  await expect(page.getByRole("button", { name: "Start 1 run" })).toBeEnabled();
  await expect(main).toContainText(
    "Most of the budget of Client for this month is spent: about $8.50 of $10.00, with about $1.50 left.",
  );
});

test("AC1 AC2 of #414 shows a command that failed, and puts what it said in the message", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  const checks = [
    { command: "pnpm lint", status: "failed" as const },
    { command: "pnpm build", status: "passed" as const },
  ];
  Object.assign(github, { running: false, checks });
  await page.goto(`${url}#/w/o/shop/s/1`);
  const main = page.getByRole("main");
  await expect(main).toContainText("Checks failed");
  await expect(main).toContainText("proves it, but something else failed.");
  await expect(main).not.toContainText("Ready to review");
  const part = main.locator("section", { hasText: "Commands that did not go well" });
  await expect(part).toContainText("pnpm lint");
  await expect(part).not.toContainText("pnpm build");
  await part.getByRole("button", { name: "Correct it with the agent" }).click();
  await expect(page.getByLabel("What should change?")).toHaveValue(
    /"pnpm lint" said:\n\n× Sort these imports\./,
  );
  expect(github.writes).toEqual([]);
  await page.getByRole("button", { name: "Send and start a new run" }).click();
  await expect(page.getByText("A new run has started")).toBeVisible();
});

test("puts a failed check in the message to the agent, and says when a message is too long", async ({
  page,
}) => {
  withShop();
  files[".github/workflows/forge.yml"] = "    uses: x/forge/.github/workflows/forge.yml@abc\n";
  Object.assign(github, { running: false, failing: true });
  await page.goto(`${url}#/w/o/shop/s/1`);
  const field = page.getByLabel("What should change?");
  const send = page.getByRole("button", { name: "Send and start a new run" });
  await field.fill("x".repeat(20_010));
  await expect(page.getByRole("alert")).toContainText("10 characters too long. Up to 20,000 fit.");
  await expect(send).toBeDisabled();

  await field.fill("Use a new migration.");
  await expect(page.getByText("A check failed. Correct it first.")).toBeVisible();
  await page.getByRole("button", { name: "Correct it with the agent" }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(
    /^Use a new migration\.\n\nA check of the pull request failed[\s\S]*"CI" said:\n\nRun test\n✖ < b>no table/,
  );
  // Nothing starts before the person has read it.
  expect(github.writes).toEqual([]);
  await send.click();
  await expect(page.getByText("A new run has started")).toBeVisible();
  expect(github.writes).toEqual(["PATCH o/shop/issues/1", "POST o/shop/issues/1/labels"]);
  expect(github.body).toContain("no table");
});

test("AC1 AC2 AC4 of #364 shows a run that ended without a click, and at once after coming back", async ({
  page,
}) => {
  withShop();
  github.running = true;
  await page.goto(`${url}#/w/o/shop/s/1`);
  const main = page.getByRole("main");
  await expect(main.getByText("Running").first()).toBeVisible();
  // Nobody clicks: the screen asks by itself.
  github.running = false;
  await expect(main.getByText("Ready to review").first()).toBeVisible({ timeout: 9_000 });

  // A finished story asks every ten seconds, so only coming back can show this so soon.
  await page.waitForTimeout(3_200);
  github.running = true;
  await page.evaluate("window.dispatchEvent(new Event('visibilitychange'))");
  await expect(main.getByText("Running").first()).toBeVisible({ timeout: 2_500 });
});

const installService = () =>
  writeFileSync(
    join(folder, "forge.service"),
    unitText({ node: "/node", cli: "/cli.js", environment: {} }),
  );
const FORGE_FILES = {
  "forge.yml": "agent: { max_usd: 2 }\n",
  ".github/workflows/forge.yml": "    uses: x/forge/.github/workflows/forge.yml@abc\n",
  "src/core/start-setup.ts": "x",
};

test("AC1 AC4 of #257 stories run in CI until a person allows this computer", async ({ page }) => {
  withShop();
  shop = fakeRepo(FORGE_FILES);
  installService();
  active = false;
  await page.goto(`${url}#/w/o/shop/config`);
  await page.getByRole("link", { name: "Where it runs" }).click();
  await expect(page.getByText("Nothing of this repo runs here.")).toBeVisible();
  await expect(page.getByText("GitHub Actions runs the story")).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByRole("listitem").filter({ hasText: "Service is missing" })).toContainText(
    "It does not run",
  );
  await main.getByRole("link", { name: "Start it on the page Background" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Running", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(main.getByText("it runs, and does the work")).toBeVisible();

  const limit = page.getByLabel("Most for one run, in dollars");
  await expect(limit).toHaveValue("2");
  const allow = page.getByRole("button", { name: "Allow this computer" });
  await expect(allow).toBeDisabled();
  await page.getByLabel("I read this, and allow it for o/shop").check();
  expect(readFileSync(join(folder, "config.yaml"), "utf8")).not.toContain("max_usd");
  await allow.click();
  await expect(page.getByText("At most $2 for one run, since")).toBeVisible();
  expect(readFileSync(join(folder, "config.yaml"), "utf8")).toContain("max_usd: 2");

  await page.getByRole("button", { name: "Run only in CI" }).click();
  await expect(page.getByText("Nothing of this repo runs here.")).toBeVisible();
  expect(readFileSync(join(folder, "config.yaml"), "utf8")).not.toContain("max_usd");
  expect(github.writes).toEqual([]);
});

test("AC2 of #257 says why an agent cannot run here, and changes no agent", async ({ page }) => {
  withShop();
  shop = fakeRepo({
    ...FORGE_FILES,
    "forge.yml": "agent: { runtime: copilot, model: auto, max_credits: 500 }\n",
  });
  await page.goto(`${url}#/w/o/shop/config/local`);
  await expect(page.getByText('chooses the agent "copilot"')).toBeVisible();
  await page.getByLabel(/^I read this/).check();
  await expect(page.getByRole("button", { name: "Allow this computer" })).toBeDisabled();
  expect(github.writes).toEqual([]);
});

test("AC2 AC3 of #257 shows all of a run on this computer, and sends one request", async ({
  page,
}) => {
  withShop();
  github.running = false;
  shop = fakeRepo(FORGE_FILES);
  installService();
  const open = async () => {
    await page.goto(`${url}#/w/o/shop/backlog`);
    await page.reload();
    await page.getByLabel("Choose Show the price").check();
    await page.getByRole("button", { name: "Read and start" }).click();
    await expect(page.getByText("This can cost up to about")).toBeVisible();
  };
  await open();
  await expect(page.getByLabel(/^On this computer/)).toHaveCount(0);

  await page.request.put(`${url}api/repos/o/shop/local`, {
    data: { max_usd: 4, confirmed: true },
  });
  computer = [{ id: "key", problem: "The service needs a key. Write it to the file." }];
  await open();
  await expect(page.getByLabel(/^In CI/)).toBeChecked();
  await page.getByLabel(/^On this computer/).check();
  await expect(page.getByText("The service needs a key. Write it to the file.")).toBeVisible();
  const go = page.getByRole("button", { name: "Start 1 run" });
  await expect(go).toBeDisabled();
  computer = [{ id: "key", found: "there is one" }];
  await page.getByRole("button", { name: "Look again" }).click();

  const main = page.getByRole("main");
  await expect(main.getByText("develop at ccccccc")).toBeVisible();
  await expect(main.getByText("Claude Code with claude-sonnet-5-6")).toBeVisible();
  await expect(main.getByText("$4.00 for all rounds and reviews together")).toBeVisible();
  await expect(main.getByText("npm test", { exact: true })).toBeVisible();
  await expect(main.getByText("A second agent judges each criterion.")).toBeVisible();
  await expect(page.getByLabel(/ForgeDev suggests/)).toHaveCount(0);
  await expect(main.getByText("This can cost up to about $4.00")).toBeVisible();
  const requests: string[] = [];
  page.on("request", (one) => {
    if (one.method() !== "GET") requests.push(one.url().split("/api/")[1] ?? "");
  });
  await go.click();
  await expect(page.getByRole("status")).toContainText("1 run started");
  expect(requests).toEqual(["start"]);
  expect(startedHere).toEqual([{ repo: "o/shop", issue: 3, plan: HERE.digest }]);
  expect(github.writes).toEqual([]);
});

/** What GitHub says when a story may start here by itself. */
const admission: AdmissionGitHub = {
  me: async () => {
    throw new ExplainedError("GitHub does not answer.");
  },
  issue: async () => ({ open: true, title: WAITING.title, body: WAITING.body }),
  defaultBranch: async () => "main",
  permissionOf: async () => "write",
  readFile: async () => "",
  branchTip: async () => undefined,
  openPullRequests: async () => [],
  openBlockers: async () => [],
  commentsBefore: async () => [],
};

test("AC2 AC4 of #262 a person approves the exact text of a story that starts here by itself", async ({
  page,
}) => {
  withShop();
  shop = fakeRepo(FORGE_FILES);
  github.running = false;
  const config = () => readFileSync(join(folder, "config.yaml"), "utf8");
  await page.request.put(`${url}api/repos/o/shop/local`, {
    data: { max_usd: 4, confirmed: true },
  });
  await page.goto(`${url}#/w/o/shop/config/local`);
  const main = page.getByRole("main");
  await expect(main.getByText("No drill showed yet")).toBeVisible();
  await expect(main.getByRole("button", { name: "Set up" })).toHaveCount(0);

  const ids = ["isolation", "stale-proof", "duplicate-publication", "recovery"];
  const drills = ids.map((id) => ({ id }));
  const at = new Date().toISOString();
  mkdirSync(join(folder, "data"), { recursive: true });
  writeFileSync(join(folder, "data/drills.json"), JSON.stringify({ version: "1.0.0", at, drills }));
  await page.reload();
  await main.getByRole("button", { name: "Set up" }).click();
  await main.getByLabel("Most for 24 hours, in dollars").fill("3");
  await expect(main.getByText("It never publishes a patch")).toBeVisible();
  expect(config()).not.toContain("max_per_day");
  await main.getByRole("button", { name: "Switch on" }).click();
  await expect(main.getByText("At most $3 for 24 hours.")).toBeVisible();

  await main.getByText(WAITING.title).click();
  await expect(main.getByText("<!-- hidden -->")).toBeVisible();
  await main.getByRole("button", { name: "Approve this text" }).click();
  await expect(main.getByText("Approved", { exact: true })).toBeVisible();
  await expect(main.getByText("#3 waits. GitHub does not answer.")).toBeVisible();
  expect(config()).toMatch(/number: 3\n\s+digest: [0-9a-f]{64}/);
  await main.getByRole("button", { name: "Take the approval back" }).click();
  await expect(main.getByText("Approved", { exact: true })).toHaveCount(0);
  await main.getByRole("button", { name: "Switch off" }).click();
  await expect(main.getByText("Off. You start each story.")).toBeVisible();
  expect(config()).not.toContain("max_per_day");
  expect(github.writes).toEqual([]);
});

/** The runs on this computer of a project with one story. */
function withLocalRuns() {
  writeFileSync(
    join(folder, "config.yaml"),
    "repos: [o/r]\nworkspaces: [{ name: My work, repos: [o/r] }]\n",
  );
  const project = createProject({ "forge.yml": "agent: { max_usd: 0.5 }\n" });
  symlinkSync(project.data, join(folder, "data"));
  return { project, journal: () => openJournal({ data: project.data }) };
}

test("AC3 of #261 the list of stories says why a local run does not start yet", async ({
  page,
}) => {
  const { project } = withLocalRuns();
  const lease = project.claimed();
  lease.note("The budget of Shop for this month is spent.");
  lease.handOver();
  await page.goto(`${url}#/w/o/r`);
  await expect(page.getByText("Waits for the service")).toBeVisible();
  await expect(page.getByText("The budget of Shop for this month is spent.")).toBeVisible();
});

test("AC1 of #258 shows a local run with its stages and evidence, also after a reload", async ({
  page,
}) => {
  const { project, journal } = withLocalRuns();
  const one = project.verified({ "src/cart.ts": "<b>cart</b>\n" });
  const id = one.execution.run;
  await page.goto(`${url}#/w/o/r`);
  const here = page
    .getByRole("region")
    .or(page.locator("section"))
    .filter({
      has: page.getByRole("heading", { name: "On this computer" }),
    });
  await expect(here.first()).toContainText("Ready to read");
  await page.getByRole("link", { name: "Open the local run of Add a cart" }).click();
  const main = page.getByRole("main");
  const seen = async () => {
    await expect(main.getByText("prove 1 of 1 criteria")).toBeVisible();
    await expect(main.getByRole("table", { name: "Criteria" })).toContainText("AC1 It works.");
    await expect(main.getByText("From this computer, not from CI.")).toBeVisible();
    await expect(main.getByText("All 3 steps are done")).toBeVisible();
    const patch = one.loaded.candidate.patch.sha256.slice(0, 12);
    await expect(main.getByText(patch).first()).toBeVisible();
  };
  await seen();
  await main.getByText("src/cart.ts").click();
  await expect(main.getByLabel("Changes in src/cart.ts")).toContainText("<b>cart</b>");
  await page.reload();
  await seen();
  // The page of the story leads to it, because GitHub does not know this story.
  await page.goto(`${url}#/w/o/r/s/9`);
  await seen();

  const lease = journal().resume(id);
  lease.enter("publishing");
  const ci = "https://github.com/o/r/actions/runs/70";
  lease.publish({ commit: "c".repeat(40), pull: 40, verification: { run: 70, url: ci } });
  lease.enter("published");
  lease.release();
  await page.reload();
  await expect(main.getByRole("link", { name: "Open the tests in CI" })).toHaveAttribute(
    "href",
    ci,
  );
  await expect(main.getByRole("link", { name: "Pull request #40" })).toBeVisible();
  await expect(main.getByText("All 4 steps are done")).toBeVisible();
  await expect(main.getByRole("button", { name: "End this run" })).toHaveCount(0);
  await expect(main.getByText("I read the patch")).toHaveCount(0);
  project.remove();
});

test("AC5 of #417 leads from a local run that failed to a refined story and a new start", async ({
  page,
}) => {
  const { project } = withLocalRuns();
  const { lease } = project.previewed({ "a.txt": "a" });
  lease.enter("verifying");
  lease.enter("failed", "The tests could not run.");
  lease.release();
  await page.goto(`${url}#/w/o/r/here/${lease.run}`);
  const main = page.getByRole("main");
  await expect(main.getByText("The tests could not run.")).toBeVisible();
  await expect(main.getByRole("button", { name: "Refine" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Start it from the backlog" })).toHaveAttribute(
    "href",
    "#/w/o/r/backlog",
  );
  project.remove();
});

test("AC2 of #258 offers only what is possible, for the keyboard too", async ({ page }) => {
  const { project, journal } = withLocalRuns();
  const { lease } = project.previewed({ "a.txt": "a" });
  lease.enter("verifying");
  lease.enter("verified");
  lease.enter("implementing");
  lease.enter("interrupted", "Forge stopped while the agent worked.");
  lease.handOver();
  await page.goto(`${url}#/w/o/r/here/${lease.run}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("status")).toContainText("Interrupted");
  await expect(main.getByText("Forge stopped while the agent worked.")).toBeVisible();
  await expect(main.getByText("I read the patch")).toHaveCount(0);

  await main.getByRole("button", { name: "Start it again" }).focus();
  await page.keyboard.press("Enter");
  await expect(main.getByRole("button", { name: "Not now" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(main.getByRole("button", { name: "Pay up to $5 more" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main.getByRole("alert")).toContainText("End this run, and start the story again.");

  await main.getByRole("button", { name: "End this run" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  // The first answer changes nothing.
  expect(journal().state(lease.run)).toBe("interrupted");
  await expect(main.getByRole("button", { name: "End this run" })).toBeVisible();
  await main.getByRole("button", { name: "End this run" }).click();
  await main.getByRole("button", { name: "End it" }).click();
  await expect(main.getByRole("status")).toContainText("Ended");
  expect(journal().state(lease.run)).toBe("cancelled");
  await expect(main.getByRole("button", { name: /End this run|Start it again/ })).toHaveCount(0);
  project.remove();
});

test("AC3 of #258 publishes only the patch that the person said they read", async ({ page }) => {
  const { project } = withLocalRuns();
  const one = project.verified({ "a.txt": "a" });
  const { sha256 } = one.loaded.candidate.patch;
  let shown = "f".repeat(64);
  await page.clock.install();
  await page.route("**/local/runs/*", async (route) => {
    const response = await route.fetch();
    const answer = await response.json();
    await route.fulfill({ json: { ...answer, patch: { ...answer.patch, sha256: shown } } });
  });
  await page.goto(`${url}#/w/o/r/here/${one.execution.run}`);
  const main = page.getByRole("main");
  const go = main.getByRole("button", { name: "Open a draft pull request" });
  await expect(go).toBeDisabled();
  await main.getByLabel("I read the patch ffffffffffff").check();
  await expect(go).toBeEnabled();
  // The files have another patch now.
  shown = sha256;
  await page.clock.runFor(16_000);
  const read = main.getByLabel(`I read the patch ${sha256.slice(0, 12)}`);
  await expect(read).not.toBeChecked();
  await expect(go).toBeDisabled();
  await read.check();
  await go.click();
  const normal = main.getByRole("button", { name: "Open a normal pull request" });
  await normal.click();
  await expect(page.getByText("Pull request #40 is there.")).toBeVisible();
  expect(published).toEqual([
    { patch: sha256, normal: false },
    { patch: sha256, normal: true },
  ]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  project.remove();
});

test("AC1 of #448 shows the values of an app in light and dark", async ({ page }) => {
  withShop();
  files["design/tokens.css"] = KIT_CSS;
  files["design/DESIGN.md"] = "# Design\n\n- One main button on each screen.\n";
  shop = fakeRepo(files);
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByRole("navigation").getByRole("link", { name: "Design" }).click();
  const light = page.getByRole("region", { name: "Light" });
  const dark = page.getByRole("region", { name: "Dark" });
  await expect(light).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(dark).toHaveCSS("background-color", "rgb(20, 20, 20)");
  const save = { name: "Save the order" };
  await expect(light.getByRole("button", save)).toHaveCSS("background-color", "rgb(31, 90, 69)");
  await expect(dark.getByRole("button", save)).toHaveCSS("background-color", "rgb(143, 211, 182)");
  await expect(light.getByRole("button", save)).toHaveCSS("border-radius", "4px");
  await expect(light.getByRole("heading", { level: 3 })).toHaveCSS("font-size", "30px");
  for (const role of ["table", "textbox"] as const)
    await expect(light.getByRole(role)).toBeVisible();
  await expect(page.getByRole("main")).toContainText("One main button on each screen.");
  await expect(page.getByRole("heading", { name: "To correct" })).toBeHidden();
});

test("AC2 of #448 says how a repo gets a design", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/design`);
  const main = page.getByRole("main");
  await expect(main).toContainText("This repo has no design kit");
  await expect(main).toContainText("/design");
  await main.getByRole("link", { name: "Open the harness" }).click();
  await expect(page).toHaveURL(/config\/harness$/);
});

test("AC3 AC4 of #448 names a wrong value, and lets nothing of the repo into its own page", async ({
  page,
}) => {
  withShop();
  const evil = "</style><script>document.title = 'evil'</script><h1>Evil</h1>";
  files["design/tokens.css"] = KIT_CSS.replace(
    /--color-main: .*/,
    `--color-main: url(https://evil.example/x);\n} body { display: none } ${evil} :root {`,
  );
  files["design/DESIGN.md"] = evil;
  shop = fakeRepo(files);
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await page.goto(`${url}#/w/o/shop/design`);
  await expect(page.getByRole("listitem").filter({ hasText: "--color-main" })).toContainText(
    "has a value that Forge cannot show",
  );
  await expect(page.getByRole("region", { name: "Light" }).getByRole("table")).toBeVisible();
  await expect(page.getByRole("main")).toContainText(evil);
  await expect(page.getByRole("heading", { name: "Evil" })).toHaveCount(0);
  await expect(page).not.toHaveTitle("evil");
  expect(asked.filter((one) => one.includes("evil"))).toEqual([]);
});

test("AC1 AC2 AC3 AC4 of #449 changes the design by eye, and saves it as a pull request", async ({
  page,
}) => {
  withShop();
  files["design/tokens.css"] = KIT_CSS;
  shop = fakeRepo(files);
  await page.goto(`${url}#/w/o/shop/design`);
  await page.getByRole("button", { name: "Change the design" }).click();
  const light = page.getByRole("region", { name: "Light" });
  const dark = page.getByRole("region", { name: "Dark" });
  const changes = page.getByRole("region", { name: "Your changes" });
  const open = changes.getByRole("button", { name: "Open a pull request" });
  await expect(open).toBeDisabled();

  await page.getByLabel("Choose main, light").fill("#a33b12");
  const save = light.getByRole("button", { name: "Save the order" });
  await expect(save).toHaveCSS("background-color", "rgb(163, 59, 18)");
  await page.getByLabel("Corners of buttons and fields, in px").fill("12");
  await expect(save).toHaveCSS("border-radius", "12px");
  await expect(changes).toContainText("--radius-control: 4px becomes 12px");
  await expect(changes).toContainText("Nothing is saved yet");

  // A color of the dark look shows that look.
  const quiet = page.getByLabel("quiet, dark", { exact: true });
  await quiet.fill("#55");
  await expect(open).toBeDisabled();
  await quiet.fill("#555555");
  await expect(dark.getByText("Quiet text for")).toHaveCSS("color", "rgb(85, 85, 85)");
  await expect(light).toBeHidden();
  const tab = page.getByRole("tab", { name: "Light" });
  expect((await tab.boundingBox())?.height).toBeGreaterThan(30);
  await expect(changes).toContainText("quiet on background is hard to read in dark");
  await quiet.fill("#a9a8a3");
  await expect(changes).not.toContainText("hard to read");
  await expect(changes.getByRole("list", { name: "New values" }).getByRole("listitem")).toHaveCount(
    2,
  );
  expect(shop.writes).toEqual([]);

  files["design/tokens.css"] = `${KIT_CSS}/* new */\n`;
  await open.click();
  await expect(changes.getByRole("alert")).toContainText("changed on GitHub");
  expect(shop.writes).toEqual([]);

  files["design/tokens.css"] = KIT_CSS;
  await open.click();
  await expect(page.getByRole("link", { name: "Pull request #9" })).toBeVisible();
  const tree = shop.writes.find(({ path }) => path === "git/trees")?.body.tree;
  expect(tree).toEqual([
    expect.objectContaining({
      path: "design/tokens.css",
      content: KIT_CSS.replace("#1f5a45, #8fd3b6", "#a33b12, #8fd3b6").replace(
        "--radius-control: 4px",
        "--radius-control: 12px",
      ),
    }),
  ]);
  await page.getByRole("button", { name: "Back to the design" }).click();
  await expect(page.getByRole("button", { name: "Change the design" })).toBeVisible();
});

const deployment = (commit: string, state: string, job: number, environmentUrl?: string) => ({
  ...{ commitOid: commit.repeat(40), createdAt: "2027-01-01T10:00:00Z" },
  ...{ creator: { login: "ana" }, ref: { name: "main" } },
  latestStatus: {
    ...{ state, logUrl: `${web}/actions/runs/5/job/${job}` },
    environmentUrl: environmentUrl ?? null,
  },
});

test("AC1 AC2 AC3 AC4 of #451 shows what runs where, and what waits", async ({ page }) => {
  withShop();
  const step = (name: string, conclusion: string) => ({ name, conclusion });
  shop = fakeRepo(files, {
    "actions/jobs/1": { steps: [step("Run deploy <b>", "failure")] },
    "actions/jobs/2": { steps: [step("Run missing=()", "success"), step("Run tar", "skipped")] },
    "actions/jobs/3": { steps: [step("Run deploy", "success")] },
    [`compare/${"c".repeat(40)}...develop`]: {
      total_commits: 1,
      commits: [{ commit: { message: "Show <i>the</i> total (#12)" } }],
    },
  });
  github.pulse = { state: "silent", since: "2027-01-01T10:00:00Z", why: "It answered 502." };
  github.deployed = {
    production: [
      deployment("b", "FAILURE", 1),
      deployment("c", "SUCCESS", 3, "https://shop.example/"),
    ],
    staging: [deployment("a", "SUCCESS", 2)],
  };
  await page.goto(`${url}#/w/o/shop/backlog`);
  await page.getByRole("navigation").getByRole("link", { name: "Infrastructure" }).click();
  const rows = page.getByRole("main").getByRole("listitem");
  const [staging, production] = [rows.nth(0), rows.nth(1)];
  await expect(staging).toContainText("Nothing runs here yet");
  await expect(staging).toContainText("went well but deployed nothing");
  await expect(production).toContainText("ccccccc is live, from main. Deployed");
  await expect(production).toContainText("by ana");
  await expect(production).toContainText("bbbbbbb failed in the step Run deploy <b>.");
  await expect(production.getByRole("link", { name: "Log" }).last()).toHaveAttribute(
    "href",
    `${web}/actions/runs/5/job/1`,
  );
  await expect(production).toContainText("does not work. It answered 502. Forge saw it first at");
  await expect(production.getByRole("link", { name: "https://shop.example/" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Not in production yet" })).toBeVisible();
  await expect(rows.nth(2)).toContainText("Show <i>the</i> total #12");
  github.pulse = { state: "answers" };
  await page.reload();
  await expect(production).toContainText("https://shop.example/ answers.");
});

test("AC5 of #451 says how to start in a repo that deploys nothing", async ({ page }) => {
  withShop();
  await page.goto(`${url}#/w/o/shop/infrastructure`);
  const main = page.getByRole("main");
  await expect(main).toContainText("This repo has no environments on GitHub");
  await expect(main).toContainText("docs/DEPLOY.md");
  await expect(main.getByRole("list")).toHaveCount(0);
});
