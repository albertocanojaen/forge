import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { junitPathProblem } from "./junit-paths.js";
import { restrictionsSchema } from "./restrictions.js";
import { MAX_CHECK_COMMAND, MAX_CHECKS } from "./test-report.js";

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
export const agentSchema = z.discriminatedUnion(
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

/** What another run of the same agent has of its own. The rest, also its limits, is of `agent`. */
const setupSchema = z.strictObject({
  model: text.optional(),
  effort: z.enum(EFFORTS, { error: `use one of ${effortNames}` }).optional(),
});

/** What a person chose for one run, instead of these parts of `forge.yml`. */
export const startSetupSchema = z.strictObject({
  agent: agentSchema,
  later_rounds: setupSchema.optional(),
  /**
   * "person" when it is not exactly what ForgeDev suggested, "trial" when ForgeDev learns from it, and
   * "automatic" when the gate chose it, because `forge.yml` says so.
   */
  by: z.enum(["forgedev", "person", "trial", "automatic"]),
});
export type StartSetup = z.infer<typeof startSetupSchema>;

const fileSchema = z.strictObject({
  version: z.literal(1).default(1),
  /** Counts only in the `forge.yml` of the default branch. The gate is the only one that reads it. */
  base_branch: branchName.optional(),
  agent: agentSchema.prefault({}),
  /** Other agents that a person can choose for a story, each with its own limits. */
  other_agents: z.array(agentSchema).optional(),
  app: z
    .strictObject({
      install: text.default("pnpm install --frozen-lockfile"),
      test: text.default("pnpm test"),
      /** Commands that must go well too, such as a build. They run after the tests. */
      checks: z.array(text.max(MAX_CHECK_COMMAND)).max(MAX_CHECKS).default([]),
      /** Formats the files that the agent changed, so that no model is paid for that. */
      format: text.max(MAX_CHECK_COMMAND).optional(),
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
    .union([z.boolean(), setupSchema], {
      error: `use true, false, or only "model" and "effort", where effort is one of ${effortNames}`,
    })
    .default(false),
  /** A stronger model or effort for the rounds after the first one, which start only when needed. */
  later_rounds: setupSchema.optional(),
  /** What ForgeDev may do without a question. It is all off without this part. */
  forgedev: z
    .strictObject({
      /** "me": a person takes the setup of each story. "automatic": without a choice, ForgeDev does. */
      choice: z.enum(["me", "automatic"]).default("me"),
      /** At most 1 of 10 safe stories starts with a cheaper setup, so that ForgeDev learns. */
      trials: z.boolean().default(false),
    })
    .optional(),
  /** The agent may stop before it writes code and ask about criteria that are not clear. */
  questions: z.boolean().default(true),
  /** The agent gets a list of the files that fit the story. Off until it is known to save money. */
  brief: z.boolean().default(false),
  /** What always holds in this project. A change that breaks one is not published. */
  restrictions: restrictionsSchema.default([]),
});

type Agent = z.infer<typeof agentSchema>;
const withSetup = (agent: Agent, setup: z.infer<typeof setupSchema> | boolean | undefined) =>
  agentSchema.safeParse({ ...agent, ...(typeof setup === "object" && setup) });

/** Each setup must be right for the agent, because it runs with the same program and key. */
const configSchema = fileSchema.superRefine((config, context) => {
  const { agent, later_rounds: later, other_agents: others = [] } = config;
  const add = (path: PropertyKey[], message: string) =>
    context.addIssue({ code: "custom", path, message });
  const names = [agent, ...others].map(({ runtime }) => runtime);
  others.forEach(({ runtime }, i) => {
    if (names.indexOf(runtime) <= i) {
      add(["other_agents"], `"${runtime}" is there twice. Name each agent once, also "agent"`);
    }
  });
  for (const key of ["review", "later_rounds"] as const) {
    if (key === "later_rounds" && agent.runtime !== "claude-code") continue;
    for (const issue of withSetup(agent, config[key]).error?.issues ?? []) {
      const isKey = issue.code === "unrecognized_keys";
      add([key, ...(isKey ? issue.keys : issue.path)], isKey ? NO_EFFORT : issue.message);
    }
  }
  if (later && agent.runtime !== "claude-code") {
    add(["later_rounds"], 'only for "runtime: claude-code". Remove it');
  } else if (later && !later.model && !later.effort) {
    add(["later_rounds"], 'give it "model", "effort" or both');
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
export const reviewerOf = ({ agent, review }: Pick<Config, "agent" | "review">): Agent =>
  withSetup(agent, review).data ?? agent;

/** The agent of the rounds after the first one. */
export const laterAgentOf = (config: Pick<Config, "agent" | "later_rounds">): Agent =>
  withSetup(config.agent, config.later_rounds).data ?? config.agent;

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
    other_agents: [runtime === "codex" ? { runtime: "claude-code" } : { runtime: "codex" }],
    guardrails: { protected_paths: ["infra/**"] },
    review: runtime !== "claude-code" || { model: "claude-haiku-5-5", effort: "medium" },
    ...(runtime === "claude-code" && {
      later_rounds: { model: "claude-opus-5-6", effort: "high" },
    }),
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
