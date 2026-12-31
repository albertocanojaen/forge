import { AGENT_GUIDE, type AgentGuide, MODELS_CHECKED } from "../core/agent-guide.js";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { chooseAgent } from "../core/choose-agent.js";
import type { Config, Runtime, StartSetup } from "../core/config.js";
import { CREDITS_PER_USD } from "../core/cost.js";
import { type Try, triesOf } from "../core/experience.js";
import type { PastStory } from "../core/history.js";
import { KINDS, type Kind } from "../core/kind.js";
import { allowedAgent } from "../core/other-agents.js";
import { type Choice, chooseSetup } from "../core/route.js";
import type { Runner } from "../core/runner.js";
import { withSetupOf } from "../core/start-setup.js";
import { type TrialInput, trialOf } from "../core/trial.js";
import type { WorkItem } from "../core/work-item.js";
import type { Api } from "./api.js";
import { type ForgeSource, readSecretNames } from "./checks.js";
import { readHistory } from "./history.js";
import { readText } from "./repo-files.js";

/** The most that one run may use, together with its AI review when that is on. */
export type RunLimit =
  { usd: number } | { credits: number } | { steps: number } | { tokens: number };

export type Suggestion = Choice & {
  limit: RunLimit;
  /** A cheaper setup that ForgeDev wants to learn from. A person can still take the usual one. */
  trial?: (Choice & { limit: RunLimit }) | undefined;
};
/** For the kind of a story. When nothing says the kind, there is one for each, and a person picks. */
export type Suggestions = { kind: Kind; byKind: Partial<Record<Kind, Suggestion>> };

/** The other agents whose key is on GitHub. Without an answer there are none. */
export async function readyAgents(api: Api, repo: string, config: Config): Promise<Runtime[]> {
  const { other_agents: others = [] } = config;
  if (others.length === 0) return [];
  const names = await readSecretNames(api, repo).catch((): string[] => []);
  return others.flatMap(({ runtime }) => (names.includes(AGENT_SECRETS[runtime]) ? [runtime] : []));
}

/** What a person can choose from in a repo. */
export type RepoSetup = {
  /** The one of `forge.yml`. */
  file: Choice["setup"];
  /** The other agents that `forge.yml` allows. */
  others: { agent: Config["agent"]; limit: RunLimit }[];
  /** `false` when the Forge of the workflow is too old to read a choice. */
  takesChoice: boolean;
  /** The day on which a person checked `models`. */
  modelsChecked: string;
} & Pick<AgentGuide[Runtime], "models" | "efforts">;

export function repoSetup(config: Config, takesChoice: boolean): RepoSetup {
  const { agent, later_rounds, other_agents = [] } = config;
  const { models, efforts } = AGENT_GUIDE[agent.runtime];
  const file = { agent, ...(later_rounds && { later_rounds }) };
  const others = other_agents.map((agent) => ({
    agent,
    limit: limitOf(withSetupOf(config, { agent, by: "person" })),
  }));
  return { file, others, takesChoice, modelsChecked: MODELS_CHECKED, models, efforts };
}

export function suggest(
  story: WorkItem,
  kind: Kind,
  config: Config,
  tries: Try[],
  /** Without it, no story is a trial. */
  now?: Pick<TrialInput, "past" | "budget">,
  /** The other agents that ForgeDev may take. */
  ready: Runtime[] = [],
): Suggestions {
  const withLimit = (choice: Choice) => ({
    ...choice,
    limit: limitOf(withSetupOf(config, { ...choice.setup, by: "forgedev" })),
  });
  const one = (each: Kind): Suggestion => {
    const routed = { ...story, kind: each };
    const choice = chooseAgent(routed, config, tries, ready);
    const usual = chooseSetup(routed, config, tries).setup;
    const trial = now && trialOf({ ...now, story: routed, config, tries, usual });
    return { ...withLimit(choice), ...(trial && { trial: withLimit(trial) }) };
  };
  const kinds: Kind[] = kind === "unknown" ? [kind, ...KINDS] : [kind];
  return { kind, byKind: Object.fromEntries(kinds.map((each) => [each, one(each)])) };
}

export function limitOf({ agent, review }: Pick<Config, "agent" | "review">): RunLimit {
  // The review has two tries with half of the limits each.
  const tries = review ? 2 : 0;
  const half = (value: number, least = 1) => Math.max(least, Math.floor(value / 2));
  switch (agent.runtime) {
    case "claude-code":
      return { usd: agent.max_usd + (tries * agent.max_usd) / 2 };
    case "copilot":
      return { credits: agent.max_credits + tries * half(agent.max_credits, 30) };
    case "opencode":
      return { steps: agent.max_steps + tries * half(agent.max_steps) };
    case "codex":
      return { tokens: agent.max_tokens + tries * half(agent.max_tokens) };
  }
}

/** What a run with it can cost at most in dollars, or `undefined` when nobody can say that. */
function dollarsOf(config: Config, agent: Config["agent"]): number | undefined {
  const own =
    agent.runtime === config.agent.runtime ? undefined : ({ agent, by: "person" } as const);
  const limit = limitOf(withSetupOf(config, own));
  if ("usd" in limit) return limit.usd;
  return "credits" in limit ? limit.credits / CREDITS_PER_USD : undefined;
}

/** The other agents for a run without a person: it never costs more than with the default one. */
export function countedAgents(config: Config): Config["agent"][] {
  const most = dollarsOf(config, config.agent);
  return (config.other_agents ?? []).filter((agent) => {
    const own = dollarsOf(config, agent);
    return own !== undefined && most !== undefined && own <= most;
  });
}

/** Why a story has to wait for a person, or `undefined` when it can start alone. */
export function whyNotAlone(runner: Runner | undefined, config: Config): string | undefined {
  if (!runner || runner === "forgedev" || runner === config.agent.runtime) return undefined;
  if (!allowedAgent(config, runner)) return `it asks for "${runner}", which is not in forge.yml`;
  if (countedAgents(config).some(({ runtime }) => runtime === runner)) return undefined;
  return `it asks for "${runner}", which can cost more than the default agent or has no limit in dollars`;
}

/** If the Forge that a workflow names has a file. The first one is what reads a choice. */
export function createVersions(api: Api, file = "src/core/start-setup.ts") {
  const known = new Map<string, boolean>();
  return async ({ repo, ref }: ForgeSource): Promise<boolean> => {
    const key = `${repo}@${ref}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    try {
      const text = await readText(api, repo, encodeURIComponent(ref), file);
      // A full commit never changes, but a branch does.
      if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(ref)) known.set(key, text !== undefined);
      return text !== undefined;
    } catch {
      // Without an answer, a run still starts with the setup of the file.
      return false;
    }
  };
}

/** Every Forge with this file knows `forgedev` in `forge.yml`. An older one stops there. */
export const knowsForgeDev = (api: Api, forge: ForgeSource): Promise<boolean> =>
  createVersions(api, "src/core/trial.ts")(forge);

/** The same for `other_agents`. */
export const knowsOtherAgents = (api: Api, forge: ForgeSource): Promise<boolean> =>
  createVersions(api, "src/core/other-agents.ts")(forge);

const LEARN_MS = 90 * 24 * 60 * 60 * 1_000;
const KEEP_MS = 10 * 60_000;

/** How the finished stories of a repo went, for the gate. It rejects when GitHub does not say it. */
export async function readTries(api: Api, repo: string, now: number): Promise<Try[]> {
  return triesOf((await readHistory(api, repo, new Date(now - LEARN_MS), [])).stories);
}

/** The stories of the last months. The page asks often, so an answer is kept a while. */
export function createExperience(api: Api, now: () => number) {
  const kept = new Map<string, { at: number; stories: Promise<PastStory[] | undefined> }>();
  /** Nothing when GitHub does not say it. Before a trial, only a new answer counts. */
  function past(repo: string, isNew = false): Promise<PastStory[] | undefined> {
    const key = repo.toLowerCase();
    const before = kept.get(key);
    if (!isNew && before && now() - before.at < KEEP_MS) return before.stories;
    const stories = readHistory(api, repo, new Date(now() - LEARN_MS)).then(
      ({ stories }) => stories,
      () => undefined,
    );
    kept.set(key, { at: now(), stories });
    return stories;
  }
  return {
    past,
    /** How the finished ones went. The fixed rules need none, so a problem here stops nothing. */
    tries: async (repos: string[]): Promise<Try[]> =>
      triesOf((await Promise.all(repos.map((repo) => past(repo)))).flatMap((all) => all ?? [])),
  };
}

/** What the page sends for a setup that is not the one of `forge.yml`. */
export type ChosenSetup = Omit<StartSetup, "by">;
