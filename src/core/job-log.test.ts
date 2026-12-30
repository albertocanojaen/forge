import { expect, it } from "vitest";
import { excerptOf, MAX_EXCERPT } from "./job-log.js";
import { addMessage, messagesIn } from "./messages.js";

const AT = "2026-01-02T10:00:00.1234567Z ";
const job = (...lines: string[]) =>
  [
    "##[group]Run pnpm install",
    "##[endgroup]",
    "installed",
    "##[group]Run pnpm check",
    "\u001b[36;1mpnpm check\u001b[0m",
    "##[endgroup]",
    ...lines,
    "##[error]Process completed with exit code 1.",
    "Post job cleanup.",
  ]
    .map((line) => AT + line)
    .join("\n");

it("gives only what the step that failed printed", () => {
  const log = job(
    "##[group]api:test",
    "✖ saves a note",
    '  error: relation "notes" does not exist',
    "      at Test.run (node:internal/test_runner/test:1458:13)",
    "      at <anonymous> (/home/runner/work/a.js:5:1153)",
    "    detail: undefined,",
    "    code: '42P01',",
    "##[endgroup]",
    "",
  );
  expect(excerptOf(log)).toBe(
    [
      "Run pnpm check",
      "✖ saves a note",
      '  error: relation "notes" does not exist',
      "    code: '42P01',",
      "Process completed with exit code 1.",
    ].join("\n"),
  );
});

it("keeps the first failure and the end of a long log", () => {
  const good = Array.from({ length: 300 }, (_, i) => `✔ works ${i}`);
  const bad = Array.from({ length: 300 }, (_, i) => `✖ fails ${i} for a reason`);
  const text = excerptOf(
    job("$ lint --error-on-warnings", "ℹ fail 0", ...good, ...bad, "sum: 300 failed"),
  );
  expect(text.length).toBeLessThanOrEqual(MAX_EXCERPT);
  expect(text).toMatch(/^…\n✖ fails 0 /);
  expect(text).toContain("sum: 300 failed");
  expect(text).not.toContain("works");
});

it("gives a text that a message can have, whatever a program prints", () => {
  const text = excerptOf(
    job("[//]: # (hidden)", "- [a]: b", "<!-- x", '<input type="text">', "::error::x", "a ⚠️ b  "),
  );
  const body = "I want a cart.\n\n## Acceptance criteria\n\n- AC1: Given a, when b, then c.\n";
  expect(messagesIn(addMessage({ title: "One", body }, text, new Date()))[0]?.text).toBe(text);
  expect(text).toContain("< !-- x");
  expect(text).not.toMatch(/^::/m);
});

it("gives the end of a log that has no error line", () => {
  expect(excerptOf("one\ntwo\n")).toBe("one\ntwo");
});
