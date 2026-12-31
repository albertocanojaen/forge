import { expect, it } from "vitest";
import { stringify } from "yaml";
import { parsePlan } from "../core/plan.js";
import { createApi } from "./api.js";
import { createStories, readProgress, reviewPlan } from "./plan.js";

const story = (key: string, needs: string[] = []) => ({
  key,
  title: `Title of ${key}`,
  story: "As a customer, I want a cart.",
  criteria: ["Given a cart, then it shows."],
  needs,
});
const plan = parsePlan(stringify({ stories: [story("a"), story("b", ["a"]), story("c", ["b"])] }));

/** GitHub with the issues of one repo. It stops working after `works` new ones. */
function setUp({ old = 0, works = 99 } = {}) {
  const issues = Array.from({ length: old }, (_, i) => ({ number: i + 1, title: "", body: "x" }));
  const sent: Record<string, unknown>[] = [];
  const state = { works };
  const answer = (issue: { number: number }) => ({
    ...issue,
    html_url: `https://github.com/o/r/issues/${issue.number}`,
  });
  const milestones: { number: number; title: string }[] = [];
  const send: typeof fetch = async (address, init) => {
    if (String(address).includes("/milestones")) {
      if (init?.method !== "POST") return Response.json(milestones);
      const one = { number: 5, ...JSON.parse(String(init.body)), open_issues: 2, closed_issues: 1 };
      milestones.push(one);
      return Response.json(one);
    }
    if (init?.method === "POST") {
      if (sent.length >= state.works) return new Response("{}", { status: 500 });
      const body = JSON.parse(String(init.body));
      sent.push(body);
      const issue = { ...body, number: issues.length + 1 };
      issues.push(issue);
      return Response.json(answer(issue), { status: 201 });
    }
    const page = Number(new URL(String(address)).searchParams.get("page"));
    const newest = issues.toReversed().slice((page - 1) * 100, page * 100);
    return Response.json(newest.map(answer));
  };
  return { api: createApi({ token: async () => "t", fetch: send }), sent, state, milestones };
}

it("AC2 shows the issues without creating one", async () => {
  const { api, sent } = setUp();
  const { stories } = await reviewPlan(api, "o/r", plan);
  expect(stories.map(({ key, issue }) => [key, issue])).toEqual([
    ["a", undefined],
    ["b", undefined],
    ["c", undefined],
  ]);
  expect(stories[1]?.text).toContain("- AC1: Given a cart, then it shows.");
  expect(sent).toEqual([]);
});

it("AC4 creates only the chosen stories, without a label, and names what blocks them", async () => {
  const { api, sent } = setUp();
  const { created } = await createStories(api, "o/r", plan, ["b", "a"]);
  expect(created.map(({ key, number }) => [key, number])).toEqual([
    ["a", 1],
    ["b", 2],
  ]);
  expect(sent.map((body) => Object.keys(body))).toEqual([
    ["title", "body"],
    ["title", "body"],
  ]);
  expect(sent[1]?.body).toContain("## Blocked by\n\n- #1\n");
});

it("AC4 creates nothing when a story needs one that is not chosen", async () => {
  const { api, sent } = setUp();
  await expect(createStories(api, "o/r", plan, ["a", "c"])).rejects.toThrow("c needs b.");
  expect(sent).toEqual([]);
});

it("AC5 goes on after a failure, and creates no story twice", async () => {
  const { api, sent, state } = setUp({ works: 1 });
  const first = await createStories(api, "o/r", plan, ["a", "b", "c"]);
  expect(first).toMatchObject({
    created: [{ key: "a" }],
    error: expect.stringMatching(/^b was not created/),
  });
  state.works = 99;
  const { created } = await createStories(api, "o/r", plan, ["a", "b", "c"]);
  expect(created.map(({ key }) => key)).toEqual(["b", "c"]);
  expect(sent[1]?.body).toContain("- #1\n");
  const { stories } = await reviewPlan(api, "o/r", plan);
  expect(stories.map(({ issue }) => issue?.number)).toEqual([1, 2, 3]);
});

it("AC5 finds stories on every page of the issues", async () => {
  const { api } = setUp({ old: 100 });
  await createStories(api, "o/r", plan, ["a"]);
  const { created } = await createStories(api, "o/r", plan, ["a", "b"]);
  expect(created.map(({ key }) => key)).toEqual(["b"]);
});

it("AC4 of #145 puts the stories of a sprint in one milestone, and says how far it is", async () => {
  const { api, sent, milestones } = setUp();
  const sprint = { name: "Sprint 2", goal: "People can pay." };
  await createStories(api, "o/r", { ...plan, sprint }, ["a"]);
  await createStories(api, "o/r", { ...plan, sprint: { ...sprint, name: "sprint 2" } }, ["b"]);
  expect(sent.map(({ milestone }) => milestone)).toEqual([5, 5]);
  expect(milestones).toMatchObject([{ title: "Sprint 2", description: "People can pay." }]);
  expect(await readProgress(api, "o/r")).toEqual(new Map([["sprint 2", { done: 1, all: 3 }]]));
});

it("AC2 of #438 says on the issue who runs it, and nothing for the default agent", async () => {
  const { api, sent } = setUp();
  const runners = { b: "forgedev", c: "copilot" } as const;
  await createStories(api, "o/r", plan, ["a", "b", "c"], { runners });
  expect(sent.map(({ labels }) => labels)).toEqual([
    undefined,
    ["agent:forgedev"],
    ["agent:copilot"],
  ]);
});
