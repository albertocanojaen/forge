import { AGENT_GUIDE, type AgentGuide, MODELS_CHECKED } from "../core/agent-guide.js";
import type { Config, Runtime, StartSetup } from "../core/config.js";
import { type Try, triesOf } from "../core/experience.js";
import { KINDS, type Kind } from "../core/kind.js";
import { type Choice, chooseSetup } from "../core/route.js";
import { withSetupOf } from "../core/start-setup.js";
import type { WorkItem } from "../core/work-item.js";
import type { Api } from "./api.js";
import type { ForgeSource } from "./checks.js";
import { readHistory } from "./history.js";
import { readText } from "./repo-files.js";

/** The most that one run may use, together with its AI review when that is on. */
export type RunLimit =
  { usd: number } | { credits: number } | { steps: number } | { tokens: number };

export type Suggestion = Choice & { limit: RunLimit };
/** For the kind of a story. When nothing says the kind, there is one for each, and a person picks. */
export type Suggestions = { kind: Kind; byKind: Partial<Record<Kind, Suggestion>> };

/** What a person can choose from in a repo. */
export type RepoSetup = {
  /** The one of `forge.yml`. */
  file: Choice["setup"];
  /** `false` when the Forge of the workflow is too old to read a choice. */
  takesChoice: boolean;
  /** The day on which a person checked `models`. */
  modelsChecked: string;
} & Pick<AgentGuide[Runtime], "models" | "efforts">;

export function repoSetup({ agent, later_rounds }: Config, takesChoice: boolean): RepoSetup {
  const { models, efforts } = AGENT_GUIDE[agent.runtime];
  const file = { agent, ...(later_rounds && { later_rounds }) };
  return { file, takesChoice, modelsChecked: MODELS_CHECKED, models, efforts };
}

export function suggest(story: WorkItem, kind: Kind, config: Config, tries: Try[]): Suggestions {
  const one = (each: Kind): Suggestion => {
    const choice = chooseSetup({ ...story, kind: each }, config, tries);
    return { ...choice, limit: limitOf(withSetupOf(config, { ...choice.setup, by: "forgedev" })) };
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

/** If the Forge that a workflow names has the file that reads a choice. */
export function createVersions(api: Api) {
  const known = new Map<string, boolean>();
  return async ({ repo, ref }: ForgeSource): Promise<boolean> => {
    const key = `${repo}@${ref}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    try {
      const text = await readText(api, repo, encodeURIComponent(ref), "src/core/start-setup.ts");
      // A full commit never changes, but a branch does.
      if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(ref)) known.set(key, text !== undefined);
      return text !== undefined;
    } catch {
      // Without an answer, a run still starts with the setup of the file.
      return false;
    }
  };
}

const LEARN_MS = 90 * 24 * 60 * 60 * 1_000;
const KEEP_MS = 10 * 60_000;

/** How the finished stories of these repos went. The page asks often, so an answer is kept a while. */
export function createExperience(api: Api, now: () => number) {
  const kept = new Map<string, { at: number; tries: Promise<Try[]> }>();
  return (repos: string[]): Promise<Try[]> => {
    const key = repos.join(" ").toLowerCase();
    const before = kept.get(key);
    if (before && now() - before.at < KEEP_MS) return before.tries;
    const since = new Date(now() - LEARN_MS);
    const read = (repo: string) =>
      readHistory(api, repo, since).then(
        ({ stories }) => stories,
        // The fixed rules need no history, so a problem with it stops nothing.
        () => [],
      );
    const tries = Promise.all(repos.map(read)).then((all) => triesOf(all.flat()));
    kept.set(key, { at: now(), tries });
    return tries;
  };
}

/** What the page sends for a setup that is not the one of `forge.yml`. */
export type ChosenSetup = Omit<StartSetup, "by">;
