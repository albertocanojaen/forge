import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { junitPathProblem } from "./junit-paths.js";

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

const junitPath = text.superRefine((path, context) => {
  const message = junitPathProblem(path);
  if (message) context.addIssue({ code: "custom", message });
});

const configSchema = z.strictObject({
  version: z.literal(1).default(1),
  agent: z
    .strictObject({
      model: text.default("claude-sonnet-5-6"),
      max_turns: z.int().positive().default(60),
      max_usd: z.number().positive().default(5),
      timeout_minutes: z.int().positive().default(30),
    })
    .prefault({}),
  app: z
    .strictObject({
      install: text.default("pnpm install --frozen-lockfile"),
      test: text.default("pnpm test"),
      junit: z.union([junitPath, z.array(junitPath).min(1)]).default("reports/junit.xml"),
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

const EXAMPLE = {
  ...configSchema.parse({}),
  guardrails: { protected_paths: ["infra/**"] },
};

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Reads the text of `forge.yml`. Pass `undefined` when the repo has no such file. */
export function parseConfig(source: string | undefined): Config {
  const result = configSchema.safeParse(parseYaml(source ?? "") ?? {});
  if (result.success) return result.data;

  const problems = result.error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => describe([...issue.path, key], "unknown key"))
      : [describe(issue.path, issue.message)],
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

function describe(path: PropertyKey[], problem: string): string {
  const key = path.map(String).join(".") || "(whole file)";
  const example = stringify(exampleFor(path, EXAMPLE)).trimEnd().replaceAll("\n", "\n    ");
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
