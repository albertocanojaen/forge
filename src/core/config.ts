import { parseDocument, stringify } from "yaml";
import { z } from "zod";

/** Paths the agent may never change. A config file can add to this list, never remove from it. */
export const BUILT_IN_PROTECTED_PATHS = [
  ".github/**",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/**",
  ".codex/**",
  ".mcp.json",
  "forge.yml",
] as const;

const text = z.string().trim().min(1);

const protectedPath = text
  .refine((path) => !path.startsWith("!"), {
    error: 'a path cannot start with "!", because the protected list cannot be shortened',
  })
  // Anything else would protect nothing without a warning.
  .refine((path) => !/[{}\\]|(^|\/)\.\.(\/|$)/.test(path), {
    error: 'use only names, "*", "**" and "?"; write one path per line instead of "{a,b}"',
  });

const timeout = z.int().positive().default(30);
/** Each agent has only the limits that it can enforce, so none is ignored without a word. */
const agentSchema = z.discriminatedUnion(
  "runtime",
  [
    z.strictObject({
      runtime: z.literal("claude-code").default("claude-code"),
      model: text.default("claude-sonnet-5-6"),
      max_turns: z.int().positive().default(60),
      max_usd: z.number().positive().default(5),
      timeout_minutes: timeout,
    }),
    z.strictObject({
      runtime: z.literal("copilot"),
      model: text.default("auto"),
      // Copilot CLI takes no lower limit than 30.
      max_credits: z.int().min(30).default(500),
      timeout_minutes: timeout,
    }),
  ],
  {
    error: ({ code }) => (code === "invalid_union" ? 'use "claude-code" or "copilot"' : undefined),
  },
);

const configSchema = z.strictObject({
  version: z.literal(1).default(1),
  agent: agentSchema.prefault({}),
  app: z
    .strictObject({
      install: text.default("pnpm install --frozen-lockfile"),
      test: text.default("pnpm test"),
      junit: text.default("reports/junit.xml"),
      screenshots: text.default("evidence/"),
    })
    .prefault({}),
  guardrails: z
    .strictObject({
      protected_paths: z
        .array(protectedPath)
        .default([])
        .transform((added) => [...new Set([...BUILT_IN_PROTECTED_PATHS, ...added])]),
    })
    .prefault({}),
});

export type Config = z.infer<typeof configSchema>;
export type Runtime = Config["agent"]["runtime"];

/** Limits that only the other agent has, and what to do about it. */
const OTHER_LIMITS = new Map([
  ["copilot max_turns", "Copilot CLI has no limit on turns. Use max_credits and timeout_minutes"],
  ["copilot max_usd", "Copilot CLI has no limit in dollars. Use max_credits; 1 credit is $0.01"],
  ["claude-code max_credits", 'only for "runtime: copilot". Use max_usd and max_turns'],
]);

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Reads the text of `forge.yml`. Pass `undefined` when the repo has no such file. */
export function parseConfig(source: string | undefined): Config {
  const file = parseYaml(source ?? "") ?? {};
  const result = configSchema.safeParse(file);
  if (result.success) return result.data;

  const agent = isRecord(file) && isRecord(file.agent) ? file.agent : {};
  const runtime = agent.runtime === "copilot" ? "copilot" : "claude-code";
  const example = {
    ...configSchema.parse({ agent: { runtime } }),
    guardrails: { protected_paths: ["infra/**"] },
  };
  const problems = result.error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => {
          const other = issue.path[0] === "agent" && OTHER_LIMITS.get(`${runtime} ${key}`);
          return describe([...issue.path, key], other || "unknown key", example);
        })
      : [describe(issue.path, issue.message, example)],
  );
  throw new ConfigError(
    `forge.yml is not valid. Fix this and run again:\n\n${problems.join("\n")}`,
  );
}

function parseYaml(source: string): unknown {
  try {
    const document = parseDocument(source);
    if (document.errors[0]) throw document.errors[0];
    return document.toJS();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`forge.yml is not valid YAML. Fix this and run again:\n\n${reason}`);
  }
}

function describe(path: PropertyKey[], problem: string, whole: unknown): string {
  const key = path.map(String).join(".") || "(whole file)";
  const example = stringify(exampleFor(path, whole)).trimEnd().replaceAll("\n", "\n    ");
  return `- ${key}: ${problem}\n  Valid example:\n    ${example}\n`;
}

/** The part of the example that `path` points at, or its closest known parent. */
function exampleFor([key, ...rest]: PropertyKey[], example: unknown): unknown {
  if (typeof key !== "string" || !isRecord(example) || !Object.hasOwn(example, key)) return example;
  return { [key]: exampleFor(rest, example[key]) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
