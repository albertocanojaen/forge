import { expect, it } from "vitest";
import { stringify } from "yaml";
import { parsePlan } from "../core/plan.js";
import { createApi } from "./api.js";
import { createRefined, replaceIssue, reviewRefined } from "./refine.js";

const story = (key: string) => ({
  key,
  title: `Title of ${key}`,
  story: "As a customer, I want a cart.",
  criteria: ["Given a cart, then it shows."],
});
const planOf = (...keys: string[]) => parsePlan(stringify({ stories: keys.map(story) }));
const BODY =
  "A cart\r\n\r\n## Blocked by\r\n\r\n- #4\r\n- o/other#7\r\n\r\n## Part of\n\n- #2\n\n<!-- forge-story:cart -->\n";

/** GitHub with one open issue, number 9. */
function setUp(old: object = {}) {
  const issue = { state: "open", title: "Cart", body: BODY, ...old };
  const sent: [string, { title: string; body: string }][] = [];
  const send: typeof fetch = async (address, init) => {
    const { method = "GET", body } = init ?? {};
    if (method !== "GET") sent.push([method, JSON.parse(String(body))]);
    if (String(address).endsWith("/issues/9")) return Response.json(issue);
    if (method === "GET") return Response.json([]);
    const number = 20 + sent.length;
    return Response.json({ number, html_url: `https://github.com/o/r/issues/${number}` });
  };
  return { api: createApi({ token: async () => "t", fetch: send }), sent, issue };
}

it("AC1 of #19 takes up to six stories", async () => {
  const { api, sent } = setUp();
  const six = ["a", "b", "c", "d", "e", "f"];
  expect((await reviewRefined(api, "o/r", planOf(...six), 9)).stories).toHaveLength(6);
  const seven = planOf(...six, "g");
  await expect(reviewRefined(api, "o/r", seven, 9)).rejects.toThrow("has 7 stories");
  await expect(createRefined(api, "o/r", seven, ["a"], 9)).rejects.toThrow("at most 6");
  expect(sent).toEqual([]);
});

it("AC2 of #19 creates the chosen stories with a link to the first issue, which stays", async () => {
  const { api, sent } = setUp();
  const plan = planOf("a", "b", "c");
  const review = await reviewRefined(api, "o/r", plan, 9);
  expect(review.replaces).toBeUndefined();
  expect(review.stories[0]?.text).toContain("## Part of\n\n- #9\n");
  expect(sent).toEqual([]);
  await createRefined(api, "o/r", plan, ["a", "c"], 9);
  expect(sent.map(([method, { title }]) => [method, title])).toEqual([
    ["POST", "Title of a"],
    ["POST", "Title of c"],
  ]);
  expect(sent.every(([, { body }]) => body.includes("## Part of\n\n- #9\n"))).toBe(true);
});

it("AC2 of #19 does not take the first issue for one of its stories", async () => {
  const { api } = setUp();
  await expect(reviewRefined(api, "o/r", planOf("cart", "b"), 9)).rejects.toThrow("another key");
});

it("AC3 of #19 shows the difference, and replaces only the text that the person saw", async () => {
  const { api, sent, issue } = setUp();
  const plan = planOf("better");
  const { replaces } = await reviewRefined(api, "o/r", plan, 9);
  expect(replaces?.diff).toMatch(/^-Cart\n/);
  expect(replaces?.diff).toContain("+- AC1: Given a cart, then it shows.\n");
  expect(replaces?.diff).toContain("\n - #4\n");
  expect(sent).toEqual([]);

  const seen = { number: 9, digest: replaces?.digest ?? "" };
  await expect(replaceIssue(api, "o/r", planOf("a", "b"), seen)).rejects.toThrow("one story");
  issue.title = "Basket";
  await expect(replaceIssue(api, "o/r", plan, seen)).rejects.toThrow("#9 changed after you read");
  expect(sent).toEqual([]);

  issue.title = "Cart";
  await replaceIssue(api, "o/r", plan, seen);
  expect(sent).toMatchObject([["PATCH", { title: "Title of better" }]]);
  // Others look for its key, and wait for what blocks it.
  expect(sent[0]?.[1].body).toMatch(
    /## Blocked by\n\n- #4\n- o\/other#7\n\n## Part of\n\n- #2\n\n<!-- forge-story:cart -->\n$/,
  );
});

it("AC2 of #19 does nothing with a closed issue or a pull request", async () => {
  for (const old of [{ state: "closed" }, { pull_request: {} }]) {
    const { api } = setUp(old);
    await expect(reviewRefined(api, "o/r", planOf("a"), 9)).rejects.toThrow("not an open issue");
  }
});

it("AC2 of #417 shows and keeps the messages of the old text", async () => {
  const text =
    "**Message of 2026-01-02.** It counts more than the text above it.\n\n> Make it blue.";
  const body = `A cart\n\n${text}\n\n## Acceptance criteria\n\n- AC1: Given a cart, then x.\n`;
  const { api, sent } = setUp({ body });
  const plan = planOf("better");
  const { replaces } = await reviewRefined(api, "o/r", plan, 9);
  expect(replaces?.diff).toContain("\n > Make it blue.\n");
  await replaceIssue(api, "o/r", plan, { number: 9, digest: replaces?.digest ?? "" });
  expect(sent[0]?.[1].body).toMatch(
    /I want a cart\.\n\n\*\*Message of 2026-01-02\.\*\* The story was refined after it.*\n\n> Make it blue\.\n\n## Acceptance/,
  );
});
