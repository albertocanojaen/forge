import { expect, it } from "vitest";
import { excerptOf, MAX_EXCERPT, openCommands } from "./job-log.js";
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

it("AC2 of #414 gives what each command said that did not go well", () => {
  const id = "0b8f5b6c-1111-4222-8333-944445555666";
  const part = (command: string, end: string, ...said: string[]) => [
    ...[`Running: ${command}`, `::stop-commands::${end}`, ...said, "", `::${end}::`],
    "The command ended with exit code 1.",
  ];
  const log = [
    ...part("pnpm test", "***", "all good"),
    ...part(
      "pnpm lint",
      id,
      "a.ts:2:1 organizeImports",
      "  \u001b[31m×\u001b[0m Sort these imports.",
    ),
    ...part("pnpm types", "***", "##[error]b.ts(1,2): error TS2532: Object is possibly undefined."),
    'Check "pnpm lint": failed.',
    'Check "pnpm types": unfinished.',
    'Check "pnpm build": passed.',
  ].map((line) => `2026-12-31T11:43:27.1234567Z ${line}`);
  expect(openCommands(log.join("\n"))).toEqual([
    { command: "pnpm lint", said: "a.ts:2:1 organizeImports\n  × Sort these imports." },
    { command: "pnpm types", said: "b.ts(1,2): error TS2532: Object is possibly undefined." },
  ]);
  expect(openCommands("nothing")).toEqual([]);
});

it("AC2 of #414 keeps the line with the file before the first failure of a long log", () => {
  const rest = Array.from({ length: 300 }, (_, i) => `  line ${i} of what the linter prints`);
  const log = ["start", "src/cart.ts:2:1 organizeImports  FIXABLE", "  × Sort these.", ...rest];
  expect(excerptOf(log.join("\n"))).toMatch(/^…\nsrc\/cart\.ts:2:1 .*\n {2}× Sort these\./);
});
