import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BUILT_IN_PROTECTED_PATHS, ConfigError, parseConfig } from "./config.js";

const builtIn = [
  ".github/**",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/**",
  ".codex/**",
  ".mcp.json",
  "forge.yml",
];

function errorFor(source: string): string {
  try {
    parseConfig(source);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).message;
  }
  throw new Error("expected parseConfig to fail");
}

describe("defaults", () => {
  const mvp = readFileSync(join(import.meta.dirname, "../../docs/MVP.md"), "utf8");
  const documented = parse(/```yaml\n(version: 1\n[\s\S]*?)```/.exec(mvp)?.[1] ?? "");

  it.each([
    ["no file", undefined],
    ["an empty file", ""],
    ["a file with only comments", "# nothing yet\n"],
  ])("AC1 applies every default of the MVP document for %s", (_name, source) => {
    expect(parseConfig(source)).toEqual({
      ...documented,
      guardrails: { protected_paths: builtIn },
    });
  });

  it("AC1 keeps the other defaults when one key is set", () => {
    const config = parseConfig("agent:\n  max_usd: 2.5\n");
    expect(config.agent).toEqual({ ...documented.agent, max_usd: 2.5 });
    expect(config.app).toEqual(documented.app);
  });
});

it("AC2 has other defaults and limits for Copilot", () => {
  expect(parseConfig("agent: { runtime: copilot }").agent).toEqual({
    runtime: "copilot",
    model: "auto",
    max_credits: 500,
    timeout_minutes: 30,
  });
});

describe("invalid files", () => {
  it.each([
    [
      "an unknown key",
      "agents: {}",
      "agents: unknown key",
      "agent:\n      runtime: claude-code\n      model: claude-sonnet-5-6",
    ],
    [
      "an unknown nested key",
      "agent: { max_turn: 3 }",
      "agent.max_turn: unknown key",
      "max_turns: 60",
    ],
    [
      "a wrong type",
      "agent: { max_turns: many }",
      "agent.max_turns: Invalid input: expected number, received string",
      "agent:\n      max_turns: 60",
    ],
    ["a limit of zero", "agent: { max_usd: 0 }", "agent.max_usd: Too small", "max_usd: 5"],
    ["an endless limit", "agent: { max_usd: .inf }", "agent.max_usd: Invalid input", "max_usd: 5"],
    [
      "an unknown agent",
      "agent: { runtime: codex }",
      'agent.runtime: use "claude-code" or "copilot"',
      "runtime: claude-code",
    ],
    [
      "a limit on turns for Copilot",
      "agent: { runtime: copilot, max_turns: 9 }",
      "agent.max_turns: Copilot CLI has no limit on turns",
      "max_credits: 500",
    ],
    [
      "a limit in dollars for Copilot",
      "agent: { runtime: copilot, max_usd: 9 }",
      "agent.max_usd: Copilot CLI has no limit in dollars",
      "max_credits: 500",
    ],
    [
      "a limit in credits for Claude Code",
      "agent: { max_credits: 90 }",
      'agent.max_credits: only for "runtime: copilot"',
      "max_usd: 5",
    ],
    [
      "fewer credits than Copilot accepts",
      "agent: { runtime: copilot, max_credits: 29 }",
      "agent.max_credits: Too small",
      "max_credits: 500",
    ],
    ["another version", "version: 2", "version: Invalid input: expected 1", "version: 1"],
    [
      "a section without keys",
      "app:",
      "app: Invalid input: expected object, received null",
      "test: pnpm test",
    ],
    [
      "a wrong list item",
      "guardrails: { protected_paths: [1] }",
      "guardrails.protected_paths.0: Invalid input",
      "- infra/**",
    ],
    ["a file that is not a map", "hello", "(whole file): Invalid input", "version: 1"],
  ])("AC2 names the key, the problem and an example for %s", (_name, source, problem, example) => {
    const message = errorFor(source);
    expect(message).toContain(`- ${problem}`);
    expect(message.split("Valid example:")[1]).toContain(example);
  });

  it("AC2 reports every problem at once", () => {
    const message = errorFor("nope: 1\nagent: { max_turns: x }\n");
    expect(message).toContain("- nope: unknown key");
    expect(message).toContain("- agent.max_turns: ");
  });

  it("explains YAML that cannot be read", () => {
    expect(errorFor("agent: [")).toMatch(/not valid YAML[\s\S]*line 1/);
  });
});

describe("protected paths", () => {
  it("AC3 adds the paths of the file to the built-in list", () => {
    const config = parseConfig('guardrails:\n  protected_paths: ["infra/**", AGENTS.md]\n');
    expect(config.guardrails.protected_paths).toEqual([...builtIn, "infra/**"]);
    expect(BUILT_IN_PROTECTED_PATHS).toEqual(builtIn);
  });

  it("AC3 keeps the built-in list when the file has an empty one", () => {
    const config = parseConfig("guardrails: { protected_paths: [] }");
    expect(config.guardrails.protected_paths).toEqual(builtIn);
  });

  it("AC3 rejects a pattern that would take a path out of the list", () => {
    expect(errorFor('guardrails: { protected_paths: ["!forge.yml"] }')).toContain(
      "cannot be shortened",
    );
  });

  it.each(["{infra,db}/**", "infra/../db"])("AC2 rejects %s, which would match nothing", (path) => {
    expect(errorFor(`guardrails: { protected_paths: ["${path}"] }`)).toContain("use only names");
  });
});
