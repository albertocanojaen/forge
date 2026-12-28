import { expect, it } from "vitest";
import { MODELS_CHECKED } from "../core/agent-guide.js";
import { createApi } from "./api.js";
import { readModelAdvice } from "./model-advice.js";
import { fakeRepo } from "./repo.fake.js";
import { openModel } from "./setup.js";

const NOW = Date.parse("2026-03-01T00:00:00Z");
const FILE = `# Ours
agent:
  model: claude-opus-5-5 # the best
  effort: high
review: { model: claude-haiku-4-5 }
`;
const apiOf = (repo: ReturnType<typeof fakeRepo>) =>
  createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      const text = String(init?.body ?? "");
      // No story in any repo.
      if (!text.includes("issues(")) return repo.send(address, init);
      const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
      return Response.json({ data: { repository: { issues } } });
    },
  });
const answers = { "actions/runs": { workflow_runs: [] } };

it("AC2 of #254 reads forge.yml only of the repos that a person looks at", async () => {
  const api = apiOf(fakeRepo({ "forge.yml": FILE }, answers));
  const { cards, problems } = await readModelAdvice(
    api,
    { group: ["o/a", "o/b"], shown: ["o/b"] },
    NOW,
  );
  expect(problems).toEqual([]);
  expect(cards.map(({ repo, part }) => [repo, part])).toEqual([
    ["o/b", "agent"],
    ["o/b", "review"],
  ]);
});

it("AC2 of #255 says that the list of models is old, by the clock that it gets", async () => {
  const read = (now: number) =>
    readModelAdvice(apiOf(fakeRepo({}, answers)), { group: ["o/a"], shown: ["o/a"] }, now);
  const checked = Date.parse(MODELS_CHECKED);
  const day = 24 * 60 * 60 * 1_000;
  expect(await read(checked + 60 * day)).not.toHaveProperty("oldList");
  expect(await read(checked + 61 * day)).toMatchObject({ oldList: MODELS_CHECKED });
});

it("AC2 of #254 says which forge.yml it could not read", async () => {
  const api = apiOf(fakeRepo({ "forge.yml": "agent: 3" }, answers));
  const { cards, problems } = await readModelAdvice(api, { group: ["o/a"], shown: ["o/a"] }, NOW);
  expect(cards).toEqual([]);
  expect(problems).toEqual([{ repo: "o/a", error: expect.stringContaining("agent") }]);
});

const agent = { model: "claude-opus-5-5", effort: "high" };
it("AC3 of #254 opens a pull request that changes only that setting", async () => {
  const change = async (part: "agent" | "review", from: typeof agent, to: object) => {
    const repo = fakeRepo({ "forge.yml": FILE });
    await openModel(apiOf(repo), "o/r", { part, from, to: { model: "new", ...to } } as never);
    expect(repo.writes.at(-1)?.path).toBe("pulls");
    const [file] = (repo.writes[0]?.body.tree ?? []) as { content: string }[];
    return file?.content;
  };
  const model = FILE.replace("claude-opus-5-5", "new");
  expect(await change("agent", agent, {})).toBe(model);
  expect(await change("agent", agent, { effort: null })).toBe(
    model.replace("  effort: high\n", ""),
  );
  expect(await change("agent", agent, { effort: "low" })).toBe(model.replace("high", "low"));
  const reviewer = { model: "claude-haiku-4-5", effort: null } as never;
  expect(await change("review", reviewer, {})).toBe(FILE.replace("claude-haiku-4-5", "new"));
});

it("AC3 of #254 changes nothing when the file is not the one of the card", async () => {
  const repo = fakeRepo({ "forge.yml": FILE });
  const to = { model: "claude-opus-5-6" };
  for (const [part, from] of [
    ["agent", { ...agent, effort: null }],
    ["review", { model: "other", effort: null }],
    ["later_rounds", { model: "claude-opus-5-5", effort: null }],
  ] as const) {
    const change = openModel(apiOf(repo), "o/r", { part, from, to });
    await expect(change).rejects.toThrow("Reload the page");
  }
  expect(repo.writes).toEqual([]);
});
