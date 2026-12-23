import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { ExplainedError } from "./failure.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "./work-item.js";

const MAX_LENGTH = 200_000;
const MAX_STORIES = 30;

const line = z
  .string()
  .trim()
  .min(1, "write a text")
  .max(800)
  .refine((text) => !/[\r\n\u2028\u2029]/.test(text), "write it on one line");
const key = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use small letters, digits and "-", such as "empty-cart"')
  .max(60);

/** How the repo of a new project is made. */
export const LAYOUTS = { spa: "A web page with React and TypeScript, made by Vite" } as const;
export type Layout = keyof typeof LAYOUTS;

const planSchema = z.strictObject({
  brief: z.string().trim().default(""),
  /** Only for a project that has no repo yet. The name is used in paths and commands. */
  project: z
    .strictObject({ name: key, layout: z.enum(Object.keys(LAYOUTS) as [Layout, ...Layout[]]) })
    .optional(),
  stories: z
    .array(
      z.strictObject({
        key,
        title: line.max(200),
        story: z.string().trim().min(1, "write a text").max(10_000),
        criteria: z.array(line).min(1, "write at least one criterion").max(20),
        read_first: z.array(line).default([]),
        out_of_scope: z.array(line).default([]),
        needs: z.array(key).default([]),
      }),
    )
    .min(1, "write at least one story")
    .max(MAX_STORIES),
});

export type Plan = z.infer<typeof planSchema>;
export type PlanStory = Plan["stories"][number];

const EXAMPLE: z.input<typeof planSchema> = {
  brief: "A small shop where people buy without an account.",
  stories: [
    {
      key: "empty-cart",
      title: "Say when the cart is empty",
      story: "As a customer, I want to see that my cart is empty, so that I know what to do next.",
      criteria: [
        'Given an empty cart, when I open it, then the page says "Your cart is empty".',
        "Given an empty cart, when I open it, then there is a link to the products.",
      ],
      read_first: ["src/cart.ts"],
      out_of_scope: ["Saving the cart"],
    },
    {
      key: "cart-total",
      title: "Show the total of the cart",
      story: "As a customer, I want to see the total, so that I know what I will pay.",
      criteria: [
        "Given two products of 5 euros, when I open the cart, then the total is 10 euros.",
      ],
      needs: ["empty-cart"],
    },
  ],
};

export const PLAN_FILE = "forge-plan.yaml";

/** What a person gives to any agent, so that it writes a plan that `parsePlan` accepts. */
function promptFor(isNew: boolean): string {
  const example = isNew ? { project: { name: "small-shop", layout: "spa" }, ...EXAMPLE } : EXAMPLE;
  const project = `
- "project" has the name of the new repo, in small letters, digits and "-", and its layout:
${Object.entries(LAYOUTS)
  .map(([name, text]) => `  - ${name}: ${text}. It has one example page and a test.`)
  .join("\n")}
- Forge creates the repo with this layout. Do not write stories to set up the project or its tests.`;
  return `Help me plan ${isNew ? "a new project that has no code yet" : "the work on this project"} as small stories. Another agent will build each story alone, with only the text of that story, and a test must prove each criterion.

First ask me what you need to know, and read the context that I point you to. Do not write code. When we agree, write the plan to the file ${PLAN_FILE} in this format:

${stringify(example, { lineWidth: 0 })}
Rules:${isNew ? project : ""}
- "key" is a short name that no other story has. Keep it when you change the story.
- One story is one small pull request. Use at most ${MAX_STORIES} stories.
- Each criterion is one line that says "Given ..., when ..., then ...", and a test can check it. Do not number them.
- "needs" has the keys of stories that must be done first. Those come earlier in the file.
- "brief", "read_first", "out_of_scope" and "needs" can be left out. Use no other fields.
- Put texts with ": " or "#" between quotes, because the file is YAML.
- Do not create issues${isNew ? " or repos" : ""}. I do that with Forge after I have read the plan.
`;
}
export const PLAN_PROMPT = promptFor(false);
export const NEW_PROJECT_PROMPT = promptFor(true);

/** Reads the untrusted text of a plan. Every error says where the mistake is. */
export function parsePlan(source: string): Plan {
  if (source.length > MAX_LENGTH) {
    throw invalid([`It has more than ${MAX_LENGTH} characters. Make several plans.`]);
  }
  const file = parseYaml(source);
  const result = planSchema.safeParse(file);
  if (!result.success) {
    throw invalid(
      result.error.issues.flatMap(({ path, message, ...issue }) =>
        issue.code === "unrecognized_keys"
          ? issue.keys.map((name) => `${place([...path, name], file)}: remove this unknown field`)
          : [`${place(path, file)}: ${message}`],
      ),
    );
  }
  const plan = result.data;
  const before = new Set<string>();
  const problems = plan.stories.flatMap((story) => {
    const found = story.needs
      .filter((need) => !before.has(need))
      .map((need) => `${story.key}, needs: no earlier story has the key "${need}"`);
    if (before.has(story.key)) found.push(`${story.key}, key: another story has it too`);
    before.add(story.key);
    return [...found, ...unreadable(story)];
  });
  if (problems.length > 0) throw invalid(problems);
  return plan;
}

const HIDDEN_KEY = /<!-- forge-story:([a-z0-9-]+) -->\s*$/;
/** The key of the story that an issue was made from. */
export const keyIn = (body: string) => HIDDEN_KEY.exec(body)?.[1];

/** The text of the issue. `numbers` has the issues of the stories that must be done first. */
export function issueBody(story: PlanStory, numbers: ReadonlyMap<string, number>): string {
  const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");
  const blockers = story.needs.map((need) => {
    const number = numbers.get(need);
    return number === undefined ? need : `#${number}`;
  });
  const sections = [
    ["Story", story.story],
    ["Acceptance criteria", list(story.criteria.map((text, i) => `AC${i + 1}: ${text}`))],
    ["Read first", list(story.read_first)],
    ["Out of scope", list(story.out_of_scope)],
    ["Blocked by", list(blockers)],
  ].filter(([, text]) => text);
  const text = sections.map(([name, content]) => `## ${name}\n\n${content}`).join("\n\n");
  return `${text}\n\n<!-- forge-story:${story.key} -->\n`;
}

/** What the gate will read in the issue. */
const readBack = (story: PlanStory): WorkItem =>
  parseWorkItem({
    issue: 1,
    title: story.title,
    body: issueBody(story, new Map()),
    baseSha: "0".repeat(40),
  });

/** Text can hide a part of itself or start a section, and then a run would get another task. */
function unreadable(story: PlanStory): string[] {
  const help = 'Remove headings, code fences, "<!--" and invisible characters';
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const list = (items: string[]) => items.map((item) => `- ${item}`).join(" ");
  try {
    const read = readBack(story);
    const pairs = [
      [read.title, story.title],
      [read.story, story.story],
      [read.criteria.map(({ text }) => text).join("\n"), story.criteria.map(flat).join("\n")],
      [read.readFirst, list(story.read_first)],
      [read.outOfScope, list(story.out_of_scope)],
    ] as const;
    // The criteria are lines already, and two of them must not become one.
    const same = pairs.every(([a, b], i) => (i === 2 ? a === b : flat(a) === flat(b)));
    return same ? [] : [`${story.key}: a run would not read the same text. ${help}`];
  } catch (error) {
    if (error instanceof WorkItemError) return [`${story.key}: a run cannot read it. ${help}`];
    throw error;
  }
}

function parseYaml(source: string): unknown {
  try {
    const document = parseDocument(source);
    if (document.errors[0]) throw document.errors[0];
    return document.toJS();
  } catch (error) {
    throw invalid([`This is not YAML: ${error instanceof Error ? error.message : String(error)}`]);
  }
}

const invalid = (problems: string[]) =>
  new ExplainedError(`The plan is not valid. Fix this and check it again:\n${problems.join("\n")}`);

/** Such as "empty-cart, criteria 2". A story without a good key gets its number. */
function place(path: PropertyKey[], file: unknown): string {
  const [top, index, ...rest] = path;
  if (top !== "stories" || typeof index !== "number") return path.join(" ") || "whole file";
  const named = z.object({ stories: z.array(z.unknown()) }).safeParse(file).data?.stories[index];
  const name = z.object({ key }).safeParse(named).data?.key ?? `story ${index + 1}`;
  const field = rest.map((part) => (typeof part === "number" ? part + 1 : String(part))).join(" ");
  return field ? `${name}, ${field}` : name;
}
