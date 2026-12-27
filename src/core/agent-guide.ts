import type { Config, Runtime } from "./config.js";

type Agent = Config["agent"];
export type AgentModel = { id: string; name: string; about: string };
export type AgentPreset = { name: string; about: string; values: Agent };
/** What a person can choose from. Every other value that `forge.yml` accepts is fine too. */
export type AgentGuide = Record<Runtime, { models: AgentModel[]; presets: AgentPreset[] }>;

const CLAUDE: AgentModel[] = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", about: "The fastest and cheapest" },
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", about: "Fast, and good at most stories" },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", about: "For long and difficult stories" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", about: "The strongest and most expensive" },
];
const [HAIKU, SONNET, OPUS] = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"] as const;

const presets = (
  economy: Agent,
  balanced: Agent,
  thorough: Agent,
): AgentGuide[Runtime]["presets"] => [
  { name: "Economy", about: "Small and clear stories", values: economy },
  { name: "Balanced", about: "The defaults of Forge", values: balanced },
  { name: "Thorough", about: "Large or difficult stories", values: thorough },
];
const claude = (model: string, max_usd: number, max_turns: number, timeout_minutes: number) =>
  ({ runtime: "claude-code", model, max_usd, max_turns, timeout_minutes }) as const;
const copilot = (max_credits: number, timeout_minutes: number) =>
  ({ runtime: "copilot", model: "auto", max_credits, timeout_minutes }) as const;
const opencode = (model: string, max_steps: number, timeout_minutes: number) =>
  ({ runtime: "opencode", model: `anthropic/${model}`, max_steps, timeout_minutes }) as const;
const codex = (model: string, max_tokens: number, timeout_minutes: number) =>
  ({ runtime: "codex", model, max_tokens, timeout_minutes }) as const;

export const AGENT_GUIDE: AgentGuide = {
  "claude-code": {
    models: CLAUDE,
    presets: presets(
      claude(HAIKU, 1, 40, 20),
      claude(SONNET, 5, 60, 30),
      claude(OPUS, 15, 120, 60),
    ),
  },
  copilot: {
    models: [{ id: "auto", name: "Automatic", about: "Copilot chooses for each task" }],
    presets: presets(copilot(100, 20), copilot(500, 30), copilot(1500, 60)),
  },
  opencode: {
    models: CLAUDE.map((one) => ({ ...one, id: `anthropic/${one.id}` })),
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
    presets: presets(
      codex("gpt-6-luna", 300_000, 20),
      codex("gpt-6.2-sol", 500_000, 30),
      codex("gpt-6.3-astra", 1_000_000, 60),
    ),
  },
};
