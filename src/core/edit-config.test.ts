import { expect, it } from "vitest";
import { ConfigError, parseConfig } from "./config.js";
import { editConfig } from "./edit-config.js";

const valuesOf = (source: string | undefined) => {
  const { agent, app } = structuredClone(parseConfig(source));
  return { agent, app };
};
const SOURCE = `# Ours
version: 1
agent:
  max_usd: 2.5 # not more
app:
  test: "npm test"
guardrails:
  protected_paths: ["infra/**"]
`;

it("AC2 changes only what is different, and keeps comments and other keys", () => {
  const values = valuesOf(SOURCE);
  values.agent.max_usd = 3;
  values.agent.model = "claude-opus-5-6";
  values.app.junit = ["a.xml", "b.xml"];
  expect(editConfig(SOURCE, values)).toBe(`# Ours
version: 1
agent:
  max_usd: 3 # not more
  model: claude-opus-5-6
app:
  test: "npm test"
  junit:
    - a.xml
    - b.xml
guardrails:
  protected_paths: ["infra/**"]
`);
});

it("AC2 gives the same text when nothing is different", () => {
  for (const source of [SOURCE, SOURCE.replaceAll("\n", "\r\n")])
    expect(editConfig(source, valuesOf(source))).toBe(source);
});

it("AC2 makes a file with only the changes when there is none", () => {
  const values = valuesOf(undefined);
  values.agent.max_turns = 20;
  expect(editConfig(undefined, values)).toBe("agent:\n  max_turns: 20\n");
});

it.each([
  ["max_usd", 0],
  ["max_turns", 1.5],
  ["timeout_minutes", Number.NaN],
  ["model", " "],
])("AC2 refuses %s: %s with the rules of forge.yml", (key, value) => {
  const values = valuesOf(SOURCE);
  Object.assign(values.agent, { [key]: value });
  expect(() => editConfig(SOURCE, values)).toThrow(ConfigError);
  expect(() => editConfig(SOURCE, values)).toThrow(`agent.${key}`);
});

it("AC2 does not write over a file that is not valid", () => {
  expect(() => editConfig("a: 1", valuesOf(""))).toThrow("a: unknown key");
});
