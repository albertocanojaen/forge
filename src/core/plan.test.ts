import { expect, it } from "vitest";
import { stringify } from "yaml";
import { issueBody, keyIn, NEW_PROJECT_PROMPT, PLAN_PROMPT, parsePlan } from "./plan.js";
import { parseWorkItem } from "./work-item.js";

const story = (change: object = {}) => ({
  key: "cart",
  title: "Show the cart",
  story: "As a customer, I want a cart.",
  criteria: ["Given a cart, then it shows."],
  ...change,
});
const read = (...stories: object[]) => parsePlan(stringify({ stories }));

it("AC1 gives a prompt with an example that is a valid plan", () => {
  const example = PLAN_PROMPT.split("in this format:\n\n")[1]?.split("\nRules:")[0] ?? "";
  expect(parsePlan(example).stories.map(({ key }) => key)).toEqual(["empty-cart", "cart-total"]);
});

it.each([
  ["a missing field", [story({ title: undefined })], "cart, title: "],
  ["an unknown field", [story({ size: 3 })], "cart, size: remove this unknown field"],
  ["a wrong criterion", [story({ criteria: ["a", "b\nc"] })], "cart, criteria 2: write it on one"],
  ["a wrong key", [story(), story({ key: "A b" })], "story 2, key: use small letters"],
  ["a key used twice", [story(), story()], "cart, key: another story has it too"],
  [
    "a need that is not there",
    [story({ needs: ["x"] })],
    'cart, needs: no earlier story has the key "x"',
  ],
  ["no stories", [], "stories: write at least one story"],
])("AC3 names the place of %s", (_, stories, message) => {
  expect(() => read(...stories)).toThrow(message);
});

it("AC3 explains text that is not YAML, and a plan that is too long", () => {
  expect(() => parsePlan("stories: [")).toThrow("This is not YAML");
  expect(() => parsePlan("")).toThrow("whole file: ");
  expect(() => parsePlan("a".repeat(200_001))).toThrow("more than 200000 characters");
});

it("AC4 names the issues that block it, and AC5 keeps its key", () => {
  const plan = read(story({ key: "first" }), story({ needs: ["first"] }));
  const body = issueBody(plan.stories[1] ?? expect.fail(), new Map([["first", 7]]));
  expect(body).toContain("## Blocked by\n\n- #7\n");
  expect(keyIn(body)).toBe("cart");
  expect(keyIn(`${body}\nmore`)).toBeUndefined();
});

it("AC6 gives the gate the same criteria", () => {
  const criteria = ["Given `a: b`, then  #1 shows.", "AC7: is only text"];
  const extra = { read_first: ["src/a.ts"], out_of_scope: ["AC9: no"] };
  const [first = expect.fail()] = read(story({ criteria, ...extra })).stories;
  const item = parseWorkItem({
    issue: 1,
    title: first.title,
    body: issueBody(first, new Map()),
    baseSha: "a".repeat(40),
  });
  expect(item.criteria).toEqual([
    { id: "AC1", text: "Given `a: b`, then #1 shows." },
    { id: "AC2", text: "AC7: is only text" },
  ]);
  expect(item).toMatchObject({ readFirst: "- src/a.ts", outOfScope: "- AC9: no" });
});

it.each([
  ["another list of criteria", { story: "x\n\n## Acceptance criteria\n\n- AC1: other" }],
  ["a small heading of another section", { story: "x\n\n### Read first\n\n- other" }],
  ["an open comment", { story: "x <!-- y" }],
  ["an open code fence", { story: "```\nx" }],
  ["a hidden criterion", { criteria: ["Given a <!-- secret --> cart."] }],
  ["invisible characters", { criteria: ["Given\u200b a cart."] }],
])("AC6 refuses a story with %s", (_, change) => {
  expect(() => read(story(change))).toThrow(/cart: a run (would not|cannot) read/);
});

it("AC1 of #115 gives a prompt for a new project, with an example that is a valid plan", () => {
  const example = NEW_PROJECT_PROMPT.split("in this format:\n\n")[1]?.split("\nRules:")[0] ?? "";
  expect(parsePlan(example).project).toEqual({ name: "small-shop", layout: "spa" });
  expect(PLAN_PROMPT).not.toContain("project:");
});

it.each(["../x", "-rf", "a b", "$(id)", "a;b", "A", ""])(
  "AC6 of #115 refuses the project name %j",
  (name) => {
    const source = stringify({ project: { name, layout: "spa" }, stories: [story()] });
    expect(() => parsePlan(source)).toThrow("project name: ");
  },
);
