import { expect, it } from "vitest";
import { writeCosts } from "../core/cost.js";
import { createApi } from "./api.js";
import { readInsights } from "./insights.js";

const NOW = Date.parse("2026-03-01T00:00:00Z");
const web = "https://github.com/o/r";
const body = `x\n\n${writeCosts([{ run: 7, attempt: 1, usd: 0.5, whole: false }])}`;
const comments = {
  nodes: [{ author: { login: "github-actions", __typename: "Bot" }, body }],
  totalCount: 1,
};
const issue = (number: number) => ({
  ...{ number, title: "x", url: `${web}/issues/${number}`, state: "CLOSED" },
  ...{ createdAt: "2026-02-01T00:00:00Z", comments, timelineItems: { nodes: [] } },
  labels: { nodes: [{ name: "forge:ready" }, { name: "bug" }] },
});

/** Each repo has this many closed stories. There is no repo "gone". */
async function read(repos: string[], count: number) {
  const since: unknown[] = [];
  const send: typeof fetch = async (url, init) => {
    if (String(url).includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
    const { query, variables } = JSON.parse(String(init?.body));
    if (variables.name === "gone") return Response.json({ data: { repository: null } });
    if (query.includes("issues(")) {
      since.push(variables.since);
      const nodes = Array.from({ length: count }, (_, i) => issue(i + 1));
      const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
      return Response.json({ data: { repository: { issues } } });
    }
    const names = [...query.matchAll(/(i\d+): pullRequests/g)].map(([, name]) => name);
    const repository = Object.fromEntries(names.map((name) => [name, { nodes: [] }]));
    return Response.json({ data: { repository } });
  };
  const api = createApi({ token: async () => "t", fetch: send });
  return { ...(await readInsights(api, repos, 30, NOW)), since };
}

it("AC2 of #215 counts the stories of all repos of a group together, in the chosen time", async () => {
  const { all, kinds, models, since } = await read(["o/a", "o/b"], 3);
  expect(all).toMatchObject({ stories: 6, finished: 6, cost: { text: "at least $3.00" } });
  expect(kinds.map(({ name, stories }) => [name, stories])).toEqual([["bug", 6]]);
  expect(models.map(({ name, stories }) => [name, stories])).toEqual([["unknown", 6]]);
  expect(since).toEqual(Array(2).fill("2026-01-30T00:00:00.000Z"));
});

it("AC2 of #215 says which repo it could not read, and counts the others", async () => {
  const { all, problems } = await read(["o/gone", "o/b"], 1);
  expect(all.stories).toBe(1);
  expect(problems).toEqual([{ repo: "o/gone", error: expect.stringContaining("o/gone") }]);
});

it("AC3 of #215 tells a time without stories from stories without records", async () => {
  expect(await read(["o/a"], 0)).toMatchObject({ all: { stories: 0 }, recorded: false });
  expect((await read(["o/a"], 1)).recorded).toBe(true);
});
