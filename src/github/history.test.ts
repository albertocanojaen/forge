import { expect, it } from "vitest";
import { writeCosts } from "../core/cost.js";
import { type RunRecord, writeRecords } from "../core/run-record.js";
import { createApi } from "./api.js";
import { readHistory } from "./history.js";

const web = "https://github.com/o/r";
const bot = { login: "github-actions", __typename: "Bot" };
const record: RunRecord = {
  ...{ run: 7, attempt: 1, round: 1, job: "implement", usd: 0.2, whole: true, status: "ok" },
  used: { runtime: "claude-code", model: "claude-sonnet-5-6", effort: null, tokens: null },
  ...{ ms: 1000, proven: 1, criteria: 1 },
};
const cost = { run: 7, attempt: 1, usd: 0.2, whole: true };
const ofForge = (records: RunRecord[]) => ({
  author: bot,
  body: `Text\n\n${writeRecords(records)}\n\n${writeCosts([cost])}`,
});
const comments = (nodes: object[], totalCount = nodes.length) => ({ nodes, totalCount });
const labeled = (name: string, createdAt: string) => ({ createdAt, label: { name } });
const issue = (number: number, change: object = {}) => ({
  ...{ number, title: `story ${number}`, url: `${web}/issues/${number}`, state: "CLOSED" },
  createdAt: "2026-01-01T00:00:00Z",
  labels: { nodes: [{ name: "forge:ready" }, { name: "bug" }] },
  comments: comments([]),
  timelineItems: {
    nodes: [
      labeled("bug", "2026-01-01T00:00:00Z"),
      labeled("forge:ready", "2026-01-02T00:00:00Z"),
      labeled("forge:ready", "2026-01-03T00:00:00Z"),
    ],
  },
  ...change,
});
const pull = (nodes: object[], change: object = {}) => ({
  ...{ number: 90, url: `${web}/pull/90`, state: "MERGED", isCrossRepository: false },
  ...{ mergedAt: "2026-01-02T01:00:00Z", comments: comments(nodes), ...change },
});

/** GitHub with these pages of issues. The last page can say that there is one more. */
async function read(pages: object[][], pulls: Record<string, object[]> = {}, endless = false) {
  const asked: Record<string, unknown>[] = [];
  const send: typeof fetch = async (url, init) => {
    if (String(url).includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes("issues(")) {
      asked.push(variables);
      const page = Math.min(asked.length, pages.length);
      const hasNextPage = endless || page < pages.length;
      const issues = { pageInfo: { hasNextPage, endCursor: `c${page}` }, nodes: pages[page - 1] };
      return Response.json({ data: { repository: { issues } } });
    }
    const names = [...query.matchAll(/(i\d+): pullRequests/g)].map(([, name]) => name);
    const repository = Object.fromEntries(
      names.map((name) => [name, { nodes: pulls[name] ?? [] }]),
    );
    return Response.json({ data: { repository } });
  };
  const api = createApi({ token: async () => "t", fetch: send });
  return { ...(await readHistory(api, "o/r", new Date("2026-01-01T00:00:00Z"))), asked };
}

it("AC1 of #213 gives a story its kind, records, state and the time from the first run to the merge", async () => {
  const { stories, complete } = await read([[issue(1)]], { i1: [pull([ofForge([record])])] });
  expect(stories).toMatchObject([
    { kind: "bug", state: "merged", records: [record], costs: [cost], msToMerge: 3_600_000 },
  ]);
  expect(complete).toBe(true);
});

it("AC1 of #213 gives no time for a story without a merge, or merged before its first run", async () => {
  const pulls = {
    i1: [pull([], { state: "CLOSED", mergedAt: null })],
    i2: [pull([], { mergedAt: "2026-01-01T12:00:00Z" })],
  };
  const { stories } = await read([[issue(1), issue(2), issue(3)]], pulls);
  expect(stories.map(({ msToMerge }) => msToMerge)).toEqual([null, null, null]);
});

it("AC1 of #245 says when a story started and was finished", async () => {
  const closed = issue(2, { closedAt: "2026-02-01T00:00:00Z", body: "text" });
  const pulls = {
    i1: [pull([], { mergedAt: "2026-01-05T00:00:00Z" })],
    i3: [pull([], { state: "CLOSED", mergedAt: null, closedAt: "2026-02-02T00:00:00Z" })],
  };
  const { stories } = await read([[issue(1), closed, issue(3), issue(4)]], pulls);
  expect(stories.map(({ finishedAt }) => finishedAt)).toEqual([
    ...["2026-01-05T00:00:00Z", "2026-02-01T00:00:00Z", "2026-02-02T00:00:00Z", undefined],
  ]);
  expect(stories[1]?.body).toBe("text");
  expect(stories[0]?.startedAt).toMatch(/^2026-01-0/);
});

it("AC2 of #213 counts no record that Forge did not write", async () => {
  const { body } = ofForge([record]);
  const fakes = [
    { author: { login: "eve", __typename: "User" }, body },
    { author: { login: "github-actions", __typename: "User" }, body },
    { author: null, body },
    { author: bot, body: `${body}\n\nMore text` },
  ];
  const pulls = { i1: [pull(fakes), pull([ofForge([record])], { isCrossRepository: true })] };
  const { stories } = await read([[issue(1, { comments: comments(fakes) })]], pulls);
  expect(stories).toMatchObject([{ records: [], costs: [] }]);
});

it("AC4 of #213 reads all pages, each story once", async () => {
  const numbers = Array.from({ length: 120 }, (_, i) => i + 1);
  const all = numbers.map((number) => issue(number));
  // A story can move to the next page while Forge reads.
  const pages = [all.slice(0, 50), all.slice(49, 100), all.slice(100)];
  const { stories, complete, asked } = await read(pages);
  expect(stories.map(({ number }) => number)).toEqual(numbers);
  expect(complete).toBe(true);
  expect(asked.map(({ after }) => after)).toEqual([null, "c1", "c2"]);
  expect(asked[0]?.since).toBe("2026-01-01T00:00:00.000Z");
});

it("AC4 of #213 says when GitHub had more stories or comments than it read", async () => {
  expect((await read([[issue(1)]], {}, true)).complete).toBe(false);
  const long = comments([], 51);
  expect((await read([[issue(1, { comments: long })]])).complete).toBe(false);
  expect((await read([[issue(1)]], { i1: [pull([], { comments: long })] })).complete).toBe(false);
});
