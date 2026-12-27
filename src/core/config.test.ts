import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  BUILT_IN_PROTECTED_PATHS,
  ConfigError,
  laterAgentOf,
  parseConfig,
  reviewerOf,
} from "./config.js";

const builtIn = [
  ".github/**",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/**",
  ".codex/**",
  ".mcp.json",
  ".opencode/**",
  "opencode.json",
  "opencode.jsonc",
  ".vscode/mcp.json",
  ".forge/**",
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
    [
      "an effort that does not exist",
      "agent: { effort: extreme }",
      'agent.effort: use one of "low", "medium", "high", "xhigh", "max"',
      "agent:\n      effort: medium",
    ],
    ...["copilot", "opencode", "codex"].map((runtime) => [
      `an effort for ${runtime}`,
      `agent: { runtime: ${runtime}, effort: low }`,
      'agent.effort: only for "runtime: claude-code", where it can be "low", "medium", "high", "xhigh", "max"',
      `runtime: ${runtime}`,
    ]),
    ["a limit of zero", "agent: { max_usd: 0 }", "agent.max_usd: Too small", "max_usd: 5"],
    ["an endless limit", "agent: { max_usd: .inf }", "agent.max_usd: Invalid input", "max_usd: 5"],
    [
      "an unknown agent",
      "agent: { runtime: aider }",
      'agent.runtime: use "claude-code", "copilot", "opencode" or "codex"',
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
    [
      "a limit in dollars for OpenCode",
      "agent: { runtime: opencode, max_usd: 9 }",
      "agent.max_usd: OpenCode has no limit in dollars",
      "max_steps: 60",
    ],
    [
      "a limit in dollars for Codex",
      "agent: { runtime: codex, max_usd: 9 }",
      "agent.max_usd: Codex has no limit in dollars",
      "max_tokens: 500000",
    ],
    [
      "a model without its provider",
      "agent: { runtime: opencode, model: claude-sonnet-5-6 }",
      "agent.model: write the provider and the model",
      "model: anthropic/claude-sonnet-5-6",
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

  it.each(["nope: 1", "hello"])("AC5 the example for '%s' does not set base_branch", (source) => {
    const message = errorFor(source);
    expect(message).toContain("Valid example:");
    expect(message).not.toContain("base_branch");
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

describe("app.junit", () => {
  it.each(["reports/junit.xml", "{apps,packages}/*/junit.xml", ["a.xml", "b/*.xml"]])(
    "AC1 AC4 keeps %j as it is",
    (junit) => {
      expect(parseConfig(JSON.stringify({ app: { junit } })).app.junit).toEqual(junit);
    },
  );

  it.each([
    ["**/junit.xml", "app.junit: use one"],
    [["a.xml", "{a,{b,c}}/j.xml"], "app.junit.1: write"],
    ["{a}/j.xml", "app.junit: write"],
    ["{..,a}/*/j.xml", 'app.junit: a path with "*" cannot have ".."'],
    ["{.,a}./*/j.xml", 'app.junit: a path with "*" cannot have ".."'],
    ["a/*{*,b}/j.xml", "app.junit: use one"],
    ["*a*a*a*a*b/j.xml", "app.junit: use at most two"],
    [[], "app.junit: Too small"],
  ])("AC1 refuses %j and says why", (junit, problem) => {
    expect(errorFor(JSON.stringify({ app: { junit } }))).toContain(problem);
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

describe("base_branch", () => {
  it.each(["staging", "release/1.x", "2.0-next", "team/a_b", "forge/other"])(
    "AC1 takes the branch %s",
    (name) => {
      expect(parseConfig(`base_branch: "${name}"`).base_branch).toBe(name);
    },
  );

  it.each([
    ...["", "--x", "-x", ".x", "/x", "x/", "x.", "a..b", "a//b", "a/.b", "x.lock", "x.lock/y"],
    ...["refs/heads/main", "HEAD", "a b", "a\\nb", "a:b", "a~1", "a^", "a*", "@", "a@{1}", "a`b"],
    ...["$(x)", "a;b", "a=b", "é", "x".repeat(201), "forge/issue-8", "Forge/Issue-8/x"],
  ])('AC3 refuses the name "%s" and shows a good one', (name) => {
    const message = errorFor(`base_branch: "${name}"`);
    expect(message).toContain("- base_branch: ");
    expect(message).toContain("base_branch: staging");
  });
});

describe("the reviewer", () => {
  const reviewer = (source: string) => reviewerOf(parseConfig(source));

  it.each(["true", "false"])("AC2 of #230 reads review: %s as before", (value) => {
    const config = parseConfig(`agent: { effort: high }\nreview: ${value}`);
    expect(config.review).toBe(value === "true");
    expect(reviewerOf(config)).toEqual(config.agent);
  });

  it("AC1 of #230 takes what is missing from the agent", () => {
    const agent = "agent: { model: big, effort: high, max_usd: 3 }\n";
    const both = { effort: "high", max_usd: 3 };
    expect(reviewer(`${agent}review: { model: small }`)).toMatchObject({ ...both, model: "small" });
    expect(reviewer(`${agent}review: { effort: low }`)).toMatchObject({
      model: "big",
      effort: "low",
    });
    expect(reviewer("agent: { runtime: copilot }\nreview: { model: x }")).toMatchObject({
      ...{ runtime: "copilot", model: "x", max_credits: 500 },
    });
  });

  it.each([
    ["review: { effort: extreme }", 'review: use true, false, or only "model" and "effort"'],
    ["review: { max_usd: 1 }", "review.max_usd: unknown key"],
    ["review: sometimes", "model: claude-haiku-5-5"],
    [
      "agent: { runtime: codex }\nreview: { effort: low }",
      'review.effort: only for "runtime: claude-code"',
    ],
    [
      "agent: { runtime: opencode }\nreview: { model: small }",
      "review.model: write the provider and the model",
    ],
  ])("says what is wrong with %j", (source, problem) => {
    expect(() => parseConfig(source)).toThrow(problem);
  });
});

describe("the later rounds", () => {
  it("AC1 AC4 of #231 have their own model and effort, or those of the agent", () => {
    const small = parseConfig("agent: { model: small, max_usd: 3 }");
    expect(laterAgentOf(small)).toEqual(small.agent);
    const both = parseConfig(
      "agent: { model: small, max_usd: 3 }\nreview: true\nlater_rounds: { model: big, effort: high }",
    );
    expect(laterAgentOf(both)).toEqual({ ...small.agent, model: "big", effort: "high" });
    expect(reviewerOf(both)).toEqual(small.agent);
  });

  it.each([
    ["later_rounds: {}", 'later_rounds: give it "model", "effort" or both'],
    ["later_rounds: { effort: extreme }", 'later_rounds.effort: use one of "low"'],
    ["later_rounds: { max_usd: 9 }", "later_rounds.max_usd: unknown key"],
    [
      "agent: { runtime: codex }\nlater_rounds: { model: big }",
      'later_rounds: only for "runtime: claude-code", because the other agents get one round',
    ],
  ])("say what is wrong with %j", (source, problem) => {
    expect(() => parseConfig(source)).toThrow(problem);
  });
});
