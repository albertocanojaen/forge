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
  Object.assign(values.agent, { max_usd: 3, model: "claude-opus-5-6" });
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

it("changes the agent, and removes the limits that only the other one has", () => {
  const { app } = valuesOf(SOURCE);
  const { agent } = parseConfig("agent: { runtime: copilot }");
  const text = editConfig(SOURCE, { agent, app });
  expect(text).not.toContain("max_usd");
  expect(parseConfig(text)).toMatchObject({ agent, app });
  expect(text).toContain("# Ours\n");
  const back = editConfig(text, valuesOf(SOURCE));
  expect(back).not.toContain("max_credits");
  expect(parseConfig(back)).toEqual(parseConfig(SOURCE));
});

it("AC1 of #228 keeps the effort, and removes it for an agent without one", () => {
  const source = "agent:\n  effort: low # cheap\n  max_usd: 2\n";
  const { agent, app } = parseConfig(source);
  expect(editConfig(source, { agent: { ...agent, max_usd: 3 } as typeof agent, app })).toBe(
    "agent:\n  effort: low # cheap\n  max_usd: 3\n",
  );
  const { agent: copilot } = parseConfig("agent: { runtime: copilot }");
  expect(editConfig(source, { agent: copilot, app })).not.toContain("effort");
});

it("keeps a command that the page does not show", () => {
  const source = SOURCE.replace(
    '  test: "npm test"\n',
    '  test: "npm test"\n  format: npm run format # free\n',
  );
  const { agent, app } = valuesOf(source);
  const { format: _, ...shown } = app;
  const text = editConfig(source, { agent, app: { ...shown, test: "npm run unit" } });
  expect(text).toBe(source.replace('"npm test"', '"npm run unit"'));
});

it("AC2 makes a file with only the changes when there is none", () => {
  const values = valuesOf(undefined);
  Object.assign(values.agent, { max_turns: 20 });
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

it("keeps the model of the reviewer, but not for another agent", () => {
  const source = "agent:\n  max_usd: 2\nreview: { model: claude-haiku-5-5 } # cheap\n";
  const { agent, app } = parseConfig(source);
  const same = editConfig(source, { agent: { ...agent, model: "claude-opus-5-6" }, app });
  expect(same).toContain("review: { model: claude-haiku-5-5 } # cheap");
  const { agent: codex } = parseConfig("agent: { runtime: codex }");
  expect(parseConfig(editConfig(source, { agent: codex, app })).review).toBe(true);
});

it("AC4 of #231 keeps the stronger setup, but not for an agent with one round", () => {
  const source = "agent:\n  max_usd: 2\nlater_rounds: { effort: high } # hard ones\n";
  const { agent, app } = parseConfig(source);
  const same = editConfig(source, { agent: { ...agent, model: "claude-haiku-5-5" }, app });
  expect(same).toContain("later_rounds: { effort: high } # hard ones");
  const { agent: codex } = parseConfig("agent: { runtime: codex }");
  expect(editConfig(source, { agent: codex, app })).not.toContain("later_rounds");
});

it("AC5 of #288 changes only the checks", () => {
  const values = valuesOf(SOURCE);
  values.app.checks = ["npm run build"];
  const text = editConfig(SOURCE, values);
  const added = text.split("\n").filter((line) => !SOURCE.split("\n").includes(line));
  expect(added.join("\n")).toMatch(/^ {2}checks:\s+(- |\[)"?npm run build"?\]?$/);
  expect(parseConfig(text).app.checks).toEqual(["npm run build"]);
});

it("AC1 AC2 of #404 adds other agents, and gives the default to one of them", () => {
  const { agent, app } = valuesOf(SOURCE);
  const codex = parseConfig("agent: { runtime: codex }").agent;
  const text = editConfig(SOURCE, { agent, app, other_agents: [codex] });
  expect(text.startsWith(SOURCE.trimEnd())).toBe(true);
  expect(parseConfig(text).other_agents).toEqual([codex]);
  // Who does not name them changes nothing.
  expect(editConfig(text, { agent, app })).toBe(text);

  expect(parseConfig(editConfig(text, { agent: codex, app }))).toMatchObject({ agent: codex });
  expect(editConfig(text, { agent: codex, app })).not.toContain("other_agents");
  const swapped = parseConfig(editConfig(text, { agent: codex, app, other_agents: [agent] }));
  expect(swapped).toMatchObject({ agent: codex, other_agents: [agent] });
  expect(editConfig(text, { agent, app, other_agents: [] })).not.toContain("other_agents");
});

it.each([
  "other_agents: [{ runtime: claude-code }]",
  "other_agents: [{ runtime: codex }, { runtime: codex }]",
])("AC1 of #404 refuses an agent that is there twice: %s", (source) => {
  expect(() => parseConfig(source)).toThrow("is there twice");
});
