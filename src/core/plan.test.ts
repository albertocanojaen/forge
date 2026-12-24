import { expect, it } from "vitest";
import { stringify } from "yaml";
import {
  architectureText,
  issueBody,
  keyIn,
  newProjectPrompt,
  newReposOf,
  PLAN_PROMPT,
  parsePlan,
} from "./plan.js";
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
  const body = issueBody(plan.stories[1] ?? expect.fail(), new Map([["first", "#7"]]));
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

const TOPICS = ["shape", "apps", "data", "services", "delivery"];
const decisions = TOPICS.map((topic) => ({ topic, choice: `Our ${topic}`, why: "Simple." }));
const project = { name: "shop", template: "product", parts: ["web"] };

it("AC1 of #123 asks for the architecture before the stories, with an example that is valid", () => {
  const manifest = {
    name: "Product",
    description: "A whole product",
    restrictions: [],
    mcp: [],
    commands: ["x"],
    parts: {
      web: { description: "A page", needs: ["api"], restrictions: [], mcp: [], insert: [] },
    },
  };
  const prompt = newProjectPrompt([{ id: "product", manifest }]);
  const example = prompt.split("in this format:\n\n")[1]?.split("\nRules:")[0] ?? "";
  expect(parsePlan(example).project).toMatchObject({ name: "small-shop", template: "product" });
  for (const topic of TOPICS) expect(prompt).toContain(`   - ${topic}: `);
  expect(prompt).toContain("- product: A whole product");
  expect(prompt).toContain("- web: A page (adds api)");
  expect(prompt.indexOf("- shape: ")).toBeLessThan(prompt.indexOf("Write the stories"));
  expect(PLAN_PROMPT).not.toContain("project:");

  expect(prompt).toContain("3. Choose a template and its parts. Forge");
  const start = { template: "product", parts: ["web"] };
  const told = newProjectPrompt([{ id: "product", manifest }], start);
  expect(told).toContain("I chose the template product with these parts: web. Use it.");
  expect(told).not.toContain("Choose a template and its parts.");
});

it("AC2 of #123 says which topic is not decided, only for a new project", () => {
  const left = decisions.filter(({ topic }) => topic !== "data");
  const source = stringify({ project, decisions: left, stories: [story()] });
  expect(() => parsePlan(source)).toThrow('decisions: nothing is decided about "data"');
  expect(parsePlan(stringify({ stories: [story()] })).decisions).toEqual([]);
});

it("AC5 of #123 writes all decisions for the repo", () => {
  const more = [...decisions, { topic: "data", choice: "Files in S3", why: "They are large." }];
  const text = architectureText(
    parsePlan(stringify({ brief: "A shop.", project, decisions: more, stories: [story()] })),
  );
  expect(text).toContain("A shop.\n\nMade from the template `product` with web.");
  expect(text).toContain(
    "- **Our data**\n  Why: Simple.\n- **Files in S3**\n  Why: They are large.",
  );
});

it.each(["../x", "-rf", "a b", "$(id)", "a;b", "A", ""])(
  "AC6 of #115 refuses the project name %j",
  (name) => {
    const source = stringify({ project: { ...project, name }, decisions, stories: [story()] });
    expect(() => parsePlan(source)).toThrow("project name: ");
  },
);

it("AC3 of #127 needs a template for each repo, and a repo for each story", () => {
  const product = {
    name: "shop",
    repos: [
      { name: "shop-api", template: "product" },
      { name: "shop-web", template: "ann/my-template" },
    ],
  };
  const read = (change: object, repo?: string) =>
    parsePlan(stringify({ product, decisions, ...change, stories: [{ ...story(), repo }] }));
  const plan = read({}, "shop-api");
  expect(newReposOf(plan).map(({ name }) => name)).toEqual(["shop-api", "shop-web"]);
  expect(architectureText({ ...plan, project: newReposOf(plan)[0] })).toContain(
    "a part of shop. The other repos: `shop-web` (ann/my-template)",
  );
  expect(() => read({})).toThrow("repo: say which repo it is for");
  expect(() => read({}, "shop")).toThrow('"product" has no repo "shop"');
  expect(() => read({ project }, "shop-api")).toThrow('leave out "project"');
  expect(() => read({ decisions: [] }, "shop-api")).toThrow("nothing is decided");
  const twice = { name: "shop", repos: [product.repos[0], product.repos[0]] };
  expect(() => read({ product: twice }, "shop-api")).toThrow('the name "shop-api"');
  const odd = { name: "shop", repos: [product.repos[0], { name: "x", template: "../../etc" }] };
  expect(() => read({ product: odd }, "shop-api")).toThrow("write a name from the list");
});

it("AC1 of #146 teaches both agents the process, with what a person decides", () => {
  for (const prompt of [PLAN_PROMPT, newProjectPrompt([])]) {
    const steps = [...prompt.matchAll(/^### (\d)\. (.+)$/gm)].map(([, , name]) => name);
    expect(steps).toEqual([
      ...["Product", "Architecture", "Data and hosting", "Restrictions", "Sprint", "Build"],
      ...["Review and merge", "End of the sprint"],
    ]);
    expect(prompt).toContain("- A **person** decides: ");
  }
});
