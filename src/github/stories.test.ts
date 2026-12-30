import { expect, it } from "vitest";
import { failureComment } from "../core/failure.js";
import { PROOF_MARKER } from "../report/proof-comment.js";
import { createApi } from "./api.js";
import { createStoryReader, readStories } from "./stories.js";

const web = "https://github.com/o/r";
const bot = { login: "github-actions", __typename: "Bot" };
const by = (author: object | null, body: string) => ({ author, body });
const proof = (id: string) =>
  `<table>\n<tr><td><code>${id}</code> <code>x</code></td><td>✅ proven</td><td>none</td><td>none</td></tr>\n</table>\n\n**Tests:** 0 failed, 1 passed, 0 skipped.\n\n${PROOF_MARKER}`;

const issue = (number: number, title: string, change: object = {}) => ({
  number,
  title,
  url: `${web}/issues/${number}`,
  state: "OPEN",
  createdAt: "2026-01-02T00:00:00Z",
  labels: { nodes: [{ name: "forge:ready" }] },
  comments: { nodes: [] },
  ...change,
});
const pull = (number: number, change: object = {}) => ({
  number,
  url: `${web}/pull/${number}`,
  state: "OPEN",
  isCrossRepository: false,
  comments: {
    nodes: [by({ login: "eve", __typename: "User" }, proof("AC9")), by(bot, proof("AC1"))],
  },
  ...change,
});
const run = (id: number, display_title: string, change: object = {}) => ({
  html_url: `${web}/actions/runs/${id}`,
  display_title,
  path: ".github/workflows/own.yml",
  status: "completed",
  conclusion: "success",
  created_at: "2026-01-03T00:00:00Z",
  referenced_workflows: [{ path: "x/forge/.github/workflows/forge.yml@abc" }],
  ...change,
});

function read(issues: object[], pulls: Record<string, object[]>, runs: object[]) {
  const queries: string[] = [];
  const send: typeof fetch = async (url, init) => {
    if (String(url).includes("/actions/runs?")) return Response.json({ workflow_runs: runs });
    const { query } = JSON.parse(String(init?.body));
    queries.push(query);
    if (query.includes("issues(")) {
      return Response.json({ data: { repository: { issues: { nodes: issues } } } });
    }
    const found = issues.map((item) => `i${(item as { number: number }).number}`);
    const nodes = Object.fromEntries(found.map((key) => [key, { nodes: pulls[key] ?? [] }]));
    return Response.json({ data: { repository: nodes } });
  };
  const api = createApi({ token: async () => "t", fetch: send });
  return { queries, stories: readStories(api, "o/r") };
}

it("AC2 gives each story its state, proof, pull request and run", async () => {
  const { stories, queries } = read(
    [issue(1, "one"), issue(2, "two"), issue(3, "three")],
    { i1: [pull(11, { isCrossRepository: true }), pull(12)] },
    [run(71, "one"), run(72, "two", { status: "in_progress", conclusion: null })],
  );
  expect(await stories).toMatchObject([
    {
      number: 1,
      state: "review",
      pull: { number: 12 },
      run: { url: `${web}/actions/runs/71` },
      proof: { criteria: [{ id: "AC1" }] },
    },
    { number: 2, state: "running", run: { url: `${web}/actions/runs/72` } },
    { number: 3, state: "waiting", run: undefined },
  ]);
  expect(queries[1]).toContain('headRefName: "forge/issue-1"');
});

it("AC1 of #212 gives each story its kind", async () => {
  const labels = { nodes: [{ name: "forge:ready" }, { name: "kind:docs" }] };
  const { stories } = read([issue(1, "fix: one", { labels }), issue(2, "two")], {}, []);
  expect((await stories).map(({ kind }) => kind)).toEqual(["docs", "unknown"]);
});

it("AC2 takes only real runs of Forge, and none when two stories have the same title", async () => {
  const active = { status: "queued", conclusion: null };
  const { stories } = read([issue(1, "one"), issue(2, "same"), issue(3, "same")], {}, [
    run(1, "one", { conclusion: "skipped" }),
    run(2, "one", { ...active, referenced_workflows: null }),
    run(3, "one", { ...active, created_at: "2026-01-01T00:00:00Z" }),
    run(4, "same", active),
  ]);
  expect((await stories).map(({ state }) => state)).toEqual(["waiting", "waiting", "waiting"]);
});

it("AC2 says why a run stopped, only with the words of Forge", async () => {
  const runUrl = `${web}/actions/runs/70/attempts/1`;
  const failure = (reason: string) =>
    failureComment({ job: "gate", cancelled: false, reason, runUrl });
  const { stories } = read(
    [
      issue(1, "one", {
        labels: { nodes: [{ name: "forge:blocked" }] },
        comments: {
          nodes: [by(bot, failure("old")), by(bot, failure("new")), by(null, failure("fake"))],
        },
      }),
    ],
    {},
    [],
  );
  expect(await stories).toMatchObject([
    { state: "stopped", reason: "gate: new", run: { url: `${web}/actions/runs/70` } },
  ]);
});

it("AC2 asks no more when a repo has no stories", async () => {
  const { stories, queries } = read([], {}, []);
  expect(await stories).toEqual([]);
  expect(queries).toHaveLength(1);
});

it("AC3 of #364 reads the stories again only after a change, or when they are old", async () => {
  let updated_at = "1";
  let time = 0;
  const asked: string[] = [];
  const send: typeof fetch = async (url, init) => {
    if (String(url).includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
    if (String(url).includes("/issues?")) return Response.json([{ number: 1, updated_at }]);
    asked.push(JSON.parse(String(init?.body)).query);
    return Response.json({ data: { repository: { issues: { nodes: [] } } } });
  };
  const reader = createStoryReader(createApi({ token: async () => "t", fetch: send }), () => time);
  await reader.read("o/r");
  await reader.read("O/R");
  expect(asked).toHaveLength(1);
  updated_at = "2";
  await reader.read("o/r");
  expect(asked).toHaveLength(2);
  time = 60_000;
  await reader.read("o/r");
  expect(asked).toHaveLength(3);
  reader.forget();
  await reader.read("o/r");
  expect(asked).toHaveLength(4);
});
