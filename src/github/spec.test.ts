import { expect, it } from "vitest";
import { stringify } from "yaml";
import { PLAN_PROMPT, parsePlan } from "../core/plan.js";
import { createApi } from "./api.js";
import { readContext } from "./context.js";
import { createStories, reviewPlan } from "./plan.js";
import { fakeRepo } from "./repo.fake.js";
import { openSpec } from "./spec.js";

const story = (key: string, part?: string) => ({
  ...{ key, title: `Title of ${key}`, story: "As a customer, I want a cart." },
  ...{ criteria: ["Given a cart, then it shows."], part },
});
const SPEC = {
  name: "cart",
  parts: [
    { key: "see", text: "A person sees the cart." },
    { key: "change", text: "A person changes the cart." },
  ],
  decisions: [{ choice: "Keep it in the browser", why: "Nobody has an account." }],
  questions: ["How long does it stay?"],
};
const source = (change: object = {}) =>
  stringify({ brief: "People buy.", spec: SPEC, stories: [story("a", "see")], ...change });
const plan = parsePlan(source());

function setUp(files: Record<string, string> = {}, answers: Record<string, unknown> = {}) {
  const { send, writes } = fakeRepo(
    { "forge.yml": "base_branch: staging", ...files },
    { "issues?state=all&per_page=100&page=1": [], pulls: [], ...answers },
  );
  const fetch: typeof send = async (address, init) => {
    const answer = await send(address, init);
    if (init?.method !== "POST" || !String(address).endsWith("/issues")) return answer;
    return Response.json({ number: 5, html_url: "https://github.com/o/r/issues/5" });
  };
  return { api: createApi({ token: async () => "t", fetch }), writes };
}

it("AC1 of #72 opens a draft PR with the goal, the decisions and the open questions", async () => {
  const { api, writes } = setUp();
  const { spec } = await reviewPlan(api, "o/r", plan);
  expect(spec).toMatchObject({ path: "specs/cart.md", state: "new", pull: undefined });
  expect(writes).toEqual([]);
  await openSpec(api, "o/r", plan);
  const tree = writes.find(({ path }) => path === "git/trees")?.body.tree;
  expect(tree).toEqual([
    expect.objectContaining({ path: "specs/cart.md", content: spec?.text, mode: "100644" }),
  ]);
  expect(spec?.text).toContain("## Goal\n\nPeople buy.\n");
  expect(spec?.text).toContain("### see\n\nA person sees the cart.\n");
  expect(spec?.text).toContain("- **Keep it in the browser**\n  Why: Nobody has an account.\n");
  expect(spec?.text).toContain("## Open questions\n\n- How long does it stay?\n");
  // To the branch where the work happens.
  expect(writes.at(-1)).toMatchObject({ path: "pulls", body: { draft: true, base: "staging" } });
});

it("opens a normal PR for the spec where GitHub has no drafts", async () => {
  const { send, writes } = fakeRepo(
    { "forge.yml": "base_branch: staging\n" },
    { "issues?state=all&per_page=100&page=1": [], pulls: [] },
  );
  const fetch: typeof send = async (address, init) => {
    const answer = await send(address, init);
    if (init?.method !== "POST" || !JSON.parse(String(init.body)).draft) return answer;
    const message = "Draft pull requests are not supported in this repository.";
    return Response.json({ message }, { status: 422 });
  };
  await openSpec(createApi({ token: async () => "t", fetch }), "o/r", plan);
  const [first, second] = writes.slice(-2);
  expect(first?.body.draft).toBe(true);
  expect(second?.body).not.toHaveProperty("draft");
  expect(second?.body.body).toContain("Review this before you merge it");
});

const pull = (ref: string, repo = "o/r") => ({
  ...{ number: 9, html_url: "https://github.com/o/r/pull/9" },
  head: { ref, repo: { full_name: repo } },
});

it("AC2 of #72 creates no story while the spec is not merged", async () => {
  const none = setUp();
  await expect(createStories(none.api, "o/r", plan, ["a"])).rejects.toThrow(
    "specs/cart.md is not merged",
  );
  const open = setUp({}, { pulls: [pull("forge-ui/spec-cart-0123456789")] });
  expect((await reviewPlan(open.api, "o/r", plan)).spec).toMatchObject({
    state: "open",
    pull: { number: 9 },
  });
  await expect(createStories(open.api, "o/r", plan, ["a"])).rejects.toThrow("Merge #9");
  await expect(openSpec(open.api, "o/r", plan)).rejects.toThrow("is in #9 already");
  expect([...none.writes, ...open.writes]).toEqual([]);
});

it.each([
  ["another spec", pull("forge-ui/spec-cart-two-0123456789")],
  ["a fork", pull("forge-ui/spec-cart-0123456789", "x/r")],
])("AC1 of #72 does not take the PR of %s for this one", async (_, other) => {
  const { api } = setUp({}, { pulls: [other] });
  expect((await reviewPlan(api, "o/r", plan)).spec?.state).toBe("new");
});

const MERGED =
  "# Spec\r\n\r\n## Parts\r\n\r\n### see\r\n\r\nx\r\n\r\n### pay\r\n\r\ny\r\n\r\n### keep\r\n\r\nz\r\n\r\n## Decisions\r\n\r\n### no part\r\n";

it("AC3 of #72 links each story to its part, and lists the parts without one", async () => {
  const body =
    "## Spec\n\n- [keep](https://github.com/o/r/blob/main/specs/cart.md#keep)\n\n<!-- forge-story:old -->\n";
  const { api, writes } = setUp(
    { "specs/cart.md": MERGED },
    {
      "issues?state=all&per_page=100&page=1": [
        { number: 3, html_url: "https://github.com/o/r/issues/3", body },
      ],
    },
  );
  const review = await reviewPlan(api, "o/r", plan);
  expect(review.spec).toMatchObject({ state: "merged", parts: ["see", "pay", "keep"] });
  // "keep" has an issue of an earlier plan.
  expect(review.uncovered).toEqual(["pay"]);
  const link = "- [see](https://github.com/o/r/blob/staging/specs/cart.md#see)";
  expect(review.stories[0]?.text).toContain(`## Spec\n\n${link}\n`);
  await createStories(api, "o/r", plan, ["a"]);
  expect(writes).toMatchObject([{ path: "issues", body: { title: "Title of a" } }]);
  expect(String(writes[0]?.body.body)).toContain(link);
});

it("AC3 of #72 takes the parts that the person merged, not those of the plan", async () => {
  const { api, writes } = setUp({ "specs/cart.md": MERGED });
  const other = parsePlan(source({ stories: [story("b", "change")] }));
  await expect(createStories(api, "o/r", other, ["b"])).rejects.toThrow(
    'The story b is for the part "change", and specs/cart.md in the repo has only see, pay, keep',
  );
  expect(writes).toEqual([]);
});

it("AC1 of #72 refuses a spec that nobody can follow", () => {
  const wrong = [
    [{ stories: [story("a")] }, 'a, part: say which part of "spec"'],
    [{ spec: undefined }, 'a, part: the plan has no "spec"'],
    [{ brief: "" }, "brief: write the goal"],
    [{ brief: "x\n\n## Parts\n\n### fake\n\ny" }, "brief: remove its headings"],
    [{ spec: { ...SPEC, name: "../x" } }, "spec name"],
    [{ spec: { ...SPEC, parts: [SPEC.parts[0], SPEC.parts[0]] } }, 'two parts have the key "see"'],
    [{ project: { name: "shop", template: "web" } }, "spec: leave it out"],
  ] as const;
  for (const [change, text] of wrong) expect(() => parsePlan(source(change))).toThrow(text);
});

it("AC1 of #72 teaches the agent the format with an example that is valid", async () => {
  const example = PLAN_PROMPT.split("which is its goal:\n\n")[1]?.split("\n- Each story")[0] ?? "";
  const stories = stringify({ stories: [story("a", "see-cart")] });
  expect(parsePlan(`brief: x\n${example}\n${stories}`).spec?.name).toBe("cart");
  const files = { "specs/cart.md": "The approved text" };
  const { api } = setUp(files, { "issues?state=all&per_page=100": [] });
  expect(await readContext(api, "o/r")).toContain("specs/cart.md:\n\nThe approved text");
});
