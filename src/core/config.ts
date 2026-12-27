import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { junitPathProblem } from "./junit-paths.js";
import { restrictionsSchema } from "./restrictions.js";

/** Paths the agent may never change. A config file can add to this list, never remove from it. */
export const BUILT_IN_PROTECTED_PATHS = [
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

// Less than git allows, so that a name is never an option, another kind of ref or Markdown.
const branchName = text.max(200).refine(
  (name) =>
    /^\w[\w./-]*$/.test(name) &&
    !/\.\.|\/[./]|[./]$|\.lock(\/|$)|^refs\/|^HEAD$/i.test(name) &&
    // A branch with work of the agent must not give the config and instructions of the next run.
    !/^forge\/issue-/i.test(name),
  {
    error:
      'use the plain name of a branch, with only letters, numbers and "." "_" "-" "/", and not a branch of Forge ("forge/issue-…")',
  },
);

const junitPath = text.superRefine((path, context) => {
  const message = junitPathProblem(path);
  if (message) context.addIssue({ code: "custom", message });
});

/** How much Claude Code thinks, from little to much. It only warns about another value, and ignores it. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
const effortNames = EFFORTS.map((name) => `"${name}"`).join(", ");
const NO_EFFORT = `only for "runtime: claude-code", where it can be ${effortNames}. Remove it`;

const timeout = z.int().positive().default(30);
/** Each agent has only the limits that it can enforce, so none is ignored without a word. */
const agentSchema = z.discriminatedUnion(
  "runtime",
  [
    z.strictObject({
      runtime: z.literal("claude-code").default("claude-code"),
      model: text.default("claude-sonnet-5-6"),
      /** Without it, Claude Code uses what it has for the model. */
      effort: z.enum(EFFORTS, { error: `use one of ${effortNames}` }).optional(),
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
    z.strictObject({
      runtime: z.literal("opencode"),
      model: text
        .regex(/^[\w.-]+\/[^\s{}]+$/, {
          error: 'write the provider and the model, such as "anthropic/claude-sonnet-5-6"',
        })
        .default("anthropic/claude-sonnet-5-6"),
      max_steps: z.int().positive().default(60),
      timeout_minutes: timeout,
    }),
    z.strictObject({
      runtime: z.literal("codex"),
      model: text.default("gpt-6.2-sol"),
      // Without what comes from the cache. Less than this is used up by reading the story.
      max_tokens: z.int().min(10_000).default(500_000),
      timeout_minutes: timeout,
    }),
  ],
  {
    error: ({ code }) =>
      code === "invalid_union" ? 'use "claude-code", "copilot", "opencode" or "codex"' : undefined,
  },
);

/** What the reviewer has of its own. The rest, also its limits, comes from `agent`. */
const reviewerSchema = z.strictObject({
  model: text.optional(),
  effort: z.enum(EFFORTS).optional(),
});

const fileSchema = z.strictObject({
  version: z.literal(1).default(1),
  /** Counts only in the `forge.yml` of the default branch. The gate is the only one that reads it. */
  base_branch: branchName.optional(),
  agent: agentSchema.prefault({}),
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
  /** A second agent run that judges each criterion. Off by default, because it costs money too. */
  review: z
    .union([z.boolean(), reviewerSchema], {
      error: `use true, false, or only "model" and "effort", where effort is one of ${effortNames}`,
    })
    .default(false),
  /** What always holds in this project. A change that breaks one is not published. */
  restrictions: restrictionsSchema.default([]),
});

const withReviewer = ({ agent, review }: Pick<z.infer<typeof fileSchema>, "agent" | "review">) =>
  agentSchema.safeParse({ ...agent, ...(typeof review === "object" && review) });

/** The reviewer must be right for the same agent, because it runs with the same program and key. */
const configSchema = fileSchema.superRefine((config, context) => {
  for (const issue of withReviewer(config).error?.issues ?? []) {
    const isKey = issue.code === "unrecognized_keys";
    const path = ["review", ...(isKey ? issue.keys : issue.path)];
    context.addIssue({ code: "custom", path, message: isKey ? NO_EFFORT : issue.message });
  }
});

export type Config = z.infer<typeof configSchema>;
export type Runtime = Config["agent"]["runtime"];
export const RUNTIMES: Runtime[] = ["claude-code", "copilot", "opencode", "codex"];

/** Settings that only another agent has, and what to do about it. */
const OTHER_SETTINGS = new Map([
  ...RUNTIMES.filter((name) => name !== "claude-code").map(
    (name) => [`${name} effort`, NO_EFFORT] as const,
  ),
  ["copilot max_turns", "Copilot CLI has no limit on turns. Use max_credits and timeout_minutes"],
  ["copilot max_usd", "Copilot CLI has no limit in dollars. Use max_credits; 1 credit is $0.01"],
  ["copilot max_steps", 'only for "runtime: opencode". Use max_credits'],
  ["claude-code max_credits", 'only for "runtime: copilot". Use max_usd and max_turns'],
  ["claude-code max_steps", 'only for "runtime: opencode". Use max_usd and max_turns'],
  ["opencode max_turns", "OpenCode counts steps. Use max_steps"],
  ["opencode max_usd", "OpenCode has no limit in dollars. Use max_steps and timeout_minutes"],
  ["opencode max_credits", 'only for "runtime: copilot". Use max_steps'],
  ["claude-code max_tokens", 'only for "runtime: codex". Use max_usd and max_turns'],
  ["copilot max_tokens", 'only for "runtime: codex". Use max_credits'],
  ["opencode max_tokens", 'only for "runtime: codex". Use max_steps'],
  ["codex max_turns", "Codex has no limit on turns. Use max_tokens and timeout_minutes"],
  ["codex max_usd", "Codex has no limit in dollars. Use max_tokens and timeout_minutes"],
  ["codex max_credits", 'only for "runtime: copilot". Use max_tokens'],
  ["codex max_steps", 'only for "runtime: opencode". Use max_tokens'],
]);

/** The agent of the review: the one that writes, with what `review` changes. */
export function reviewerOf(config: Pick<Config, "agent" | "review">): Config["agent"] {
  return withReviewer(config).data ?? config.agent;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Reads the text of `forge.yml`. Pass `undefined` when the repo has no such file. */
export function parseConfig(source: string | undefined): Config {
  const file = parseYaml(source ?? "") ?? {};
  const result = configSchema.safeParse(file);
  if (result.success) return result.data;

  const agent = isRecord(file) && isRecord(file.agent) ? file.agent : {};
  const runtime = RUNTIMES.find((name) => name === agent.runtime) ?? "claude-code";
  // Without `base_branch`, because a person who copies the example would send the PRs elsewhere.
  const effort = runtime === "claude-code" ? { effort: "medium" } : {};
  const example = {
    ...configSchema.parse({ agent: { runtime, ...effort } }),
    guardrails: { protected_paths: ["infra/**"] },
    review: runtime !== "claude-code" || { model: "claude-haiku-5-5", effort: "medium" },
    restrictions: [
      {
        id: "web-without-database",
        rule: "The page gets its data from the API, never from the database.",
        checks: [{ kind: "imports", in: ["apps/web/**"], never: ["@app/db"] }],
      },
    ],
  };
  const problems = result.error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => {
          const other = issue.path[0] === "agent" && OTHER_SETTINGS.get(`${runtime} ${key}`);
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
  const good = path[0] === "base_branch" ? { base_branch: "staging" } : whole;
  const example = stringify(exampleFor(path, good)).trimEnd().replaceAll("\n", "\n    ");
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
