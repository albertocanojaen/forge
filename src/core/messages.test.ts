import { expect, it } from "vitest";
import { addMessage, keepMessages, messagesIn } from "./messages.js";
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

it("AC2 of #417 keeps the messages in a refined text, which counts more", () => {
  const old = add(add(`I want a cart.\n\n${CRITERIA}`, "Use a blue button."), "And\n\nlarger.");
  const refined = { title: "Two", body: `## Story\n\nA basket.\n\n${CRITERIA}` };
  const next = keepMessages(refined, messagesIn(old));
  expect(messagesIn(next)).toEqual(messagesIn(old));
  expect(next.match(/The story was refined after it/g)).toHaveLength(2);
  expect(next).not.toContain("counts more than the text above");
  expect(read(next)).toMatchObject({ criteria: read(refined.body).criteria });
  expect(read(next).story).toContain("A basket.");
  // A later message counts more than the refined text again, until somebody refines it once more.
  const later = add(next, "Now red.");
  expect(later).toMatch(/It counts more than the text above it\.\n\n> Now red\./);
  expect(keepMessages(refined, messagesIn(later))).not.toContain("counts more than the text above");
  expect(keepMessages(refined, [])).toBe(refined.body);
  const long = { date: "2026-01-02", text: "x".repeat(65_000) };
  expect(() => keepMessages(refined, [long])).toThrow("no room");
});
