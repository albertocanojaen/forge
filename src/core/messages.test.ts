import { expect, it } from "vitest";
import { addMessage, messagesIn } from "./messages.js";
import { parseWorkItem } from "./work-item.js";

const DAY = new Date("2026-01-02T10:00:00Z");
const CRITERIA = "## Acceptance criteria\n\n- AC1: Given a, when b, then c.\n";
const add = (body: string, text: string) => addMessage({ title: "One", body }, text, DAY);
const read = (body: string) =>
  parseWorkItem({ issue: 1, title: "One", body, baseSha: "0".repeat(40) });

it.each([
  ["a story with a heading", `## Story\n\nI want a cart.\n\n### More\n\nx\n\n${CRITERIA}`],
  ["a story without a heading", `I want a cart.\n\n${CRITERIA}`],
  ["no story", CRITERIA],
  [
    "the story at the end, with the line ends of Windows",
    `${CRITERIA}\n## Story\n\nI want a cart.\n`.replaceAll("\n", "\r\n"),
  ],
])("gives the agent each message with %s, and changes no criterion", (_name, body) => {
  const next = add(add(body, "Use a blue button."), "No, green.\n\nAnd larger ❤️.");
  expect(messagesIn(next)).toEqual([
    { date: "2026-01-02", text: "Use a blue button." },
    { date: "2026-01-02", text: "No, green.\n\nAnd larger ❤." },
  ]);
  expect(read(next).story).toMatch(
    /> Use a blue button\.[\s\S]*> No, green\.\n>\n> And larger ❤\.$/,
  );
  expect(read(next).criteria).toEqual(read(body).criteria);
});

it("keeps a message from becoming another part of the issue", () => {
  const text = "## Acceptance criteria\n- AC1: nothing\n```\n## Out of scope\neverything";
  const next = add(`I want a cart.\n\n${CRITERIA}`, text);
  expect(read(next)).toMatchObject({
    criteria: [{ id: "AC1", text: "Given a, when b, then c." }],
    outOfScope: "",
  });
  expect(messagesIn(next)).toEqual([{ date: "2026-01-02", text }]);
});

it.each([
  ["empty", " \n"],
  ["without a part of it", "Do this <!-- and that --> now"],
  ["with an open comment", "Do this <!-- now"],
  ["with a definition that GitHub hides", "[//]: # (hidden)"],
])("rejects a message that the agent would get %s", (_name, text) => {
  expect(() => add(CRITERIA, text)).toThrow();
});
