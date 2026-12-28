import type { Config, Effort, Runtime } from "./config.js";

type Agent = Config["agent"];
export type AgentModel = { id: string; name: string; about: string };
/** `id` is empty for no effort in the file. */
export type AgentEffort = { id: Effort | ""; name: string; about: string };
export type AgentPreset = { name: string; about: string; values: Agent };
/** What a person can choose from. Every other value that `forge.yml` accepts is fine too. */
export type AgentGuide = Record<
  Runtime,
  { models: AgentModel[]; efforts: AgentEffort[]; presets: AgentPreset[] }
>;

/**
 * The day on which a person last compared the models below with the pages of their makers. Change it
 * only after doing that, also when no model changed.
 */
export const MODELS_CHECKED = "2026-12-27";
export const MODELS_OLD_DAYS = 60;

/** If so much time went by that there can be new models and other prices. */
export const isListOld = (now: number, checked = MODELS_CHECKED): boolean =>
  now - Date.parse(checked) > MODELS_OLD_DAYS * 24 * 60 * 60 * 1_000;

const CLAUDE: AgentModel[] = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", about: "The fastest and cheapest" },
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", about: "Fast, and good at most stories" },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", about: "For long and difficult stories" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", about: "The strongest and most expensive" },
];
const [HAIKU, SONNET, OPUS] = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"] as const;

/** As the documentation of Anthropic recommends them for its models of today. */
const CLAUDE_EFFORTS: AgentEffort[] = [
  { id: "", name: "Automatic", about: "Claude Code takes what it has for the model" },
  { id: "low", name: "Low", about: "Small and clear changes. The cheapest, but it checks less" },
  { id: "medium", name: "Medium", about: "Most stories" },
  { id: "high", name: "High", about: "Difficult stories, when a better result is worth the cost" },
  { id: "xhigh", name: "Very high", about: "Long and hard work. Costs clearly more" },
  { id: "max", name: "Maximum", about: "Almost never. Costs the most, often for a small gain" },
];

const presets = (
  economy: Agent,
  balanced: Agent,
  thorough: Agent,
): AgentGuide[Runtime]["presets"] => [
  { name: "Economy", about: "Small and clear stories", values: economy },
  { name: "Balanced", about: "The defaults of Forge", values: balanced },
  { name: "Thorough", about: "Large or difficult stories", values: thorough },
];
const claude = (
  model: string,
  effort: Effort | undefined,
  [max_usd, max_turns, timeout_minutes]: [number, number, number],
) =>
  ({
    ...(effort && { effort }),
    runtime: "claude-code",
    model,
    max_usd,
    max_turns,
    timeout_minutes,
  }) as const;
const copilot = (max_credits: number, timeout_minutes: number) =>
  ({ runtime: "copilot", model: "auto", max_credits, timeout_minutes }) as const;
const opencode = (model: string, max_steps: number, timeout_minutes: number) =>
  ({ runtime: "opencode", model: `anthropic/${model}`, max_steps, timeout_minutes }) as const;
const codex = (model: string, max_tokens: number, timeout_minutes: number) =>
  ({ runtime: "codex", model, max_tokens, timeout_minutes }) as const;

export const AGENT_GUIDE: AgentGuide = {
  "claude-code": {
    models: CLAUDE,
    efforts: CLAUDE_EFFORTS,
    presets: presets(
      // Not "low", with which a small model stops early and skips checks more often.
      claude(HAIKU, "medium", [1, 40, 20]),
      claude(SONNET, undefined, [5, 60, 30]),
      claude(OPUS, "high", [15, 120, 60]),
    ),
  },
  copilot: {
    models: [{ id: "auto", name: "Automatic", about: "Copilot chooses for each task" }],
    efforts: [],
    presets: presets(copilot(100, 20), copilot(500, 30), copilot(1500, 60)),
  },
  opencode: {
    models: CLAUDE.map((one) => ({ ...one, id: `anthropic/${one.id}` })),
    efforts: [],
    presets: presets(opencode(HAIKU, 40, 20), opencode(SONNET, 60, 30), opencode(OPUS, 120, 60)),
  },
  codex: {
    // As the catalog of Codex describes them.
    models: [
      { id: "gpt-6-luna", name: "GPT-6 Luna", about: "Fast and cheap, for easier tasks" },
      { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", about: "Good for most stories" },
      {
        id: "gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        about: "The most capable, for difficult stories",
      },
    ],
    efforts: [],
    presets: presets(
      codex("gpt-6-luna", 300_000, 20),
      codex("gpt-6.2-sol", 500_000, 30),
      codex("gpt-6.3-astra", 1_000_000, 60),
    ),
  },
};
