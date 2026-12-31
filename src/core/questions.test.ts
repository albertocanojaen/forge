import { expect, it } from "vitest";
import { buildPrompt } from "./agent-run.js";
import { parseConfig } from "./config.js";
import { newProjectPrompt, PLAN_PROMPT, refinePrompt } from "./plan.js";
import { askedAbout, readQuestions } from "./questions.js";
import { correctCriteria, parseWorkItem } from "./work-item.js";

const criteria = ["AC1", "AC2", "AC3"].map((id) => ({ id, text: "x" }));
const ask = (...questions: object[]) => JSON.stringify({ questions });
const one = { about: ["AC1", "AC3"], question: "Is the cart kept\n after a day?" };

it("AC1 of #400 reads the questions at the end of an answer, and which criteria they are about", () => {
  const answer = `I read them.\n${ask({ ...one, options: ["Yes", "No"] }, { about: ["AC2"], question: "Which **currency**, as in AC9?" })}\nDone.`;
  const text = readQuestions(answer, criteria);
  expect(text).toBe(
    "1. AC1, AC3: Is the cart kept after a day?\n   a) Yes\n   b) No\n\n2. AC2: Which **currency**, as in AC9?",
  );
  expect(askedAbout(text ?? "")).toEqual(["AC1", "AC3", "AC2"]);
});

it.each([
  ["no JSON", "Which currency?"],
  ["JSON that is cut off", ask(one).slice(0, -3)],
  ["no question", ask()],
  ["a criterion that the story does not have", ask({ ...one, about: ["AC4"] })],
  ["a question about nothing", ask({ ...one, about: [] })],
  ["an empty question", ask({ ...one, question: " \n" })],
  ["too many", ask(one, one, one, one, one, one)],
])("AC1 of #400 takes no question from an answer with %s", (_name, answer) => {
  expect(readQuestions(answer, criteria)).toBeUndefined();
});

it("AC1 AC3 of #400 lets the agent ask only before there is work, and never with questions: false", () => {
  const task = parseWorkItem({
    ...{ issue: 1, title: "x", baseSha: "0".repeat(40) },
    body: "## Criteria\n\n- AC1: x\n",
  });
  const prompt = (file: string, findings?: string[]) =>
    buildPrompt(task, parseConfig(file), findings);
  expect(prompt("")).toContain("Stop and ask when two of them cannot both be true");
  expect(prompt("")).not.toContain("Nobody can answer questions");
  for (const other of [prompt("questions: false"), prompt("", []), prompt("", ["AC1 failed"])]) {
    expect(other).toContain("Nobody can answer questions. Make the simplest choice");
    expect(other).not.toContain("Stop and ask");
  }
});

it("AC8 of #400 tells each agent that plans to look for unclear criteria before it writes", () => {
  for (const prompt of [PLAN_PROMPT, refinePrompt(3), newProjectPrompt([])]) {
    expect(prompt).toContain("Look for two that cannot both be true, also in different stories");
    expect(prompt).toContain("Do not choose for me.");
  }
});

const correct = (body: string, changes: Record<string, string>) =>
  correctCriteria({ title: "Cart", body }, changes);

it("AC4 of #400 corrects a criterion and leaves the rest of the issue as it is", () => {
  const body = `I want a cart.

## Acceptance criteria

- [ ] **AC1**: The cart is kept
  for a day.
  - also on a phone
- AC2: The cart is empty on each visit.

* One without an id

## Read first

- AC2: The cart is empty on each visit.

<!-- forge-story:cart -->
`;
  const next = correct(body, { AC1: "The cart is kept\nfor 30 days." });
  expect(next).toBe(
    body.replace(
      "The cart is kept\n  for a day.\n  - also on a phone",
      "The cart is kept for 30 days.",
    ),
  );
  const both = correct("## Criteria\n\n1. One\n2. Two\n\n### AC7: Seven\n\ntext\n", {
    ...{ AC1: "First", AC7: "Last" },
  });
  expect(both).toBe("## Criteria\n\n1. First\n2. Two\n\n### AC7: Last\n");
  expect(correct("## Criteria\r\n\r\nOne thing\r\n\r\nAnother\r\n", { AC2: "Other" })).toBe(
    "## Criteria\n\nOne thing\n\nOther\n",
  );
});

it.each([
  ["hidden text", { AC1: "x <!-- y -->" }],
  ["nothing that a run reads", { AC1: "\u200b" }],
  ["the id of another one", { AC2: "AC1: x" }],
])("AC4 of #400 changes nothing for a criterion with %s", (_name, changes) => {
  expect(() => correct("## Criteria\n\n- AC1: One\n- Two\n", changes)).toThrow(
    /exactly like this, so nothing changed/,
  );
});
