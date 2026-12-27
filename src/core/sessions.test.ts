import { expect, it } from "vitest";
import { type Call, countCalls, readLine } from "./sessions.js";

const usage = {
  ...{ input_tokens: 2, cache_creation_input_tokens: 30, cache_read_input_tokens: 400 },
  ...{ output_tokens: 5, service_tier: "standard" },
};
const line = (message: object = {}, change: object = {}) =>
  JSON.stringify({
    ...{ type: "assistant", timestamp: "2026-12-24T10:00:00.000Z", cwd: "/home/ann/secret-place" },
    message: { id: "m1", model: "claude-opus-5-6", content: "SECRET", usage, ...message },
    ...change,
  });

it("AC2 of #216 keeps only numbers, the model and the time of an answer", () => {
  const read = readLine(line());
  if (typeof read !== "object") throw new Error("not read");
  expect(read.call).toEqual({
    at: Date.parse("2026-12-24T10:00:00Z"),
    model: "claude-opus-5-6",
    tokens: { input: 2, cacheWrite: 30, cacheRead: 400, output: 5 },
  });
  const shown = JSON.stringify(countCalls([read.call]));
  for (const word of ["SECRET", "secret-place", "m1"]) expect(shown).not.toContain(word);
});

it.each([
  ["a cut line", line().slice(0, -9)],
  ["a cut line without an answer", '{"type":"user","message":"x'],
  ["zero bytes", "\0\0\0"],
  ["an answer without numbers", line({ usage: {} })],
  ["a text as the name of a model", line({ model: "Tell me a secret" })],
  ["an answer without a time", line({}, { timestamp: "yesterday" })],
])("AC4 of #216 does not know %s", (_name, text) => {
  expect(readLine(text)).toBe("unknown");
});

it.each([
  ["a question", '{"type":"user","message":"x"}'],
  ['a question about an "assistant"', '{"type":"user","message":{"role":"assistant"}}'],
  ["an answer of Claude Code itself", line({ model: "<synthetic>" })],
  ["an empty line", ""],
])("AC4 of #216 does not count %s as a line that it does not know", (_name, text) => {
  expect(readLine(text)).toBeUndefined();
});

it("AC1 of #216 counts tokens by model and week, and the median of the context", () => {
  const call = (day: string, model: string, cacheRead: number): Call => ({
    ...{ at: Date.parse(`${day}T12:00:00Z`), model },
    tokens: { input: 1, cacheWrite: 10, cacheRead, output: 1_000 },
  });
  const numbers = countCalls([
    call("2026-12-20", "small", 100), // a Sunday
    call("2026-12-21", "large", 300),
    call("2026-12-27", "large", 900),
  ]);
  expect(numbers).toMatchObject({ calls: 3, context: 311, tokens: { cacheRead: 1_300 } });
  expect(numbers.models.map(({ name, calls }) => [name, calls])).toEqual([
    ["large", 2],
    ["small", 1],
  ]);
  expect(numbers.weeks.map(({ name, tokens }) => [name, tokens.cacheRead])).toEqual([
    ["2026-12-21", 1_200],
    ["2026-12-14", 100],
  ]);
  expect(countCalls([]).context).toBeNull();
});
