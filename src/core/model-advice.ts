import { AGENT_GUIDE, type AgentModel } from "./agent-guide.js";
import type { Config } from "./config.js";
import { ENOUGH_TO_LEARN, isWith, keepsFailing, type Try } from "./experience.js";
import type { PastStory } from "./history.js";
import { ENOUGH } from "./insights.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
export const UNUSED_DAYS = 30;

type Agent = Config["agent"];
type Setup = { model: string; effort: string | null };
/** The places of `forge.yml` that can name a model. */
export const MODEL_PARTS = ["agent", "later_rounds", "review"] as const;
export type ModelPart = (typeof MODEL_PARTS)[number];

/** One change of `forge.yml` that a person can accept. */
export type ModelAdvice = {
  repo: string;
  part: ModelPart;
  why: "cheaper" | "unused" | "old";
  from: Setup;
  /** Without `effort`, the one of the file stays. */
  to: { model: string; effort?: string | null | undefined };
  /** For a person, without any text of a story. */
  title: string;
  text: string;
};

export type AdviceFacts = {
  repo: string;
  config: Pick<Config, "agent" | "later_rounds" | "review">;
  /** Of all repos that ForgeDev learns from together. */
  tries: Try[];
  /** Of this repo only. */
  stories: PastStory[];
  /** When `forge.yml` changed last. Without it, nobody can say that a model is not used. */
  changedAt: number | undefined;
  now: number;
};

/** At most one card for each part, because two for the same line could say different things. */
export function adviseModels(facts: AdviceFacts): ModelAdvice[] {
  const { agent, later_rounds, review } = facts.config;
  const first = cheaper(facts) ?? unused(facts) ?? old(facts, "agent", setupOf(agent));
  const others = [
    ["later_rounds", later_rounds],
    ["review", typeof review === "object" ? review : undefined],
  ] as const;
  return [
    ...(first ? [first] : []),
    ...others.flatMap(([part, setup]) => {
      if (!setup?.model) return [];
      const card = old(facts, part, { model: setup.model, effort: setup.effort ?? null });
      return card ? [card] : [];
    }),
  ];
}

export const setupOf = (agent: Agent): Setup => ({
  model: agent.model,
  effort: ("effort" in agent && agent.effort) || null,
});
const nameOf = ({ model, effort }: Setup) => `${model}${effort ? ` with ${effort} effort` : ""}`;
const money = (usd: number) => `about $${usd.toFixed(2)}`;

/** What stories with a known cost say. `null` when there are too few, or none was merged. */
function resultOf(tries: Try[]) {
  const known = tries.flatMap(({ usd, ...one }) => (usd === null ? [] : [{ ...one, usd }]));
  const merged = known.filter((one) => one.merged).length;
  if (known.length < ENOUGH_TO_LEARN || merged === 0) return null;
  const solved = known.filter((one) => one.solved).length;
  const usd = known.reduce((sum, one) => sum + one.usd, 0) / merged;
  return { count: known.length, solved, rate: solved / known.length, usd };
}

/** A setup that solved as many stories of a kind for less, and no other kind worse. */
function cheaper({ repo, config, tries }: AdviceFacts): ModelAdvice | undefined {
  const { agent, review } = config;
  const from = setupOf(agent);
  const current = Map.groupBy(
    tries.filter((one) => isWith(one, agent) && one.kind !== "unknown"),
    ({ kind }) => kind,
  );
  const cards = candidatesOf(tries, agent).flatMap((to) => {
    const results = [...current].flatMap(([kind, own]) => {
      const others = tries.filter(
        (one) =>
          one.kind === kind &&
          one.runtime === agent.runtime &&
          one.model === to.model &&
          one.effort === to.effort,
      );
      const [now, next] = [resultOf(own), resultOf(others)];
      if (!now || !next) return [];
      const saved = now.usd - next.usd;
      const asGood = next.rate >= now.rate && !keepsFailing(others);
      return [{ kind, now, next, saved, asGood }];
    });
    // The setting is for all kinds, so it must not be worse for one of them.
    if (results.some(({ asGood }) => !asGood)) return [];
    const [best] = results.sort((a, b) => b.saved - a.saved);
    // Less than a cent would be "$0.00".
    return best && best.saved >= 0.01 ? [{ to, ...best }] : [];
  });
  const [best] = cards.sort((a, b) => b.saved - a.saved);
  if (!best) return undefined;
  const { to, kind, now, next, saved } = best;
  return {
    ...{ repo, part: "agent", why: "cheaper", from, to },
    title: `Take ${nameOf(to)} in ${repo}`,
    text: [
      `Of the kind "${kind}", Forge knows ${next.count} finished stories with it and ${now.count} with ${nameOf(from)}.`,
      `It solved ${next.solved} of ${next.count} in the first round, and the current setup ${now.solved} of ${now.count}.`,
      `A merged story cost ${money(next.usd)} instead of ${money(now.usd)}, so ${money(saved)} less.`,
      "These are different stories, so small differences say little.",
      `The change counts for all kinds of work${review === true ? ", and for the AI review" : ""}.`,
    ].join(" "),
  };
}

/** What stories started with. Only models that Forge knows, because the names come from comments. */
function candidatesOf(tries: Try[], agent: Agent): Setup[] {
  const { models, efforts } = AGENT_GUIDE[agent.runtime];
  const found = tries.flatMap((one): [string, Setup][] => {
    const { runtime, model, effort } = one;
    if (runtime !== agent.runtime || model === null || isWith(one, agent)) return [];
    if (!models.some(({ id }) => id === model)) return [];
    if (effort !== null && !efforts.some(({ id }) => id === effort)) return [];
    return [[`${model} ${effort}`, { model, effort }]];
  });
  return [...new Map(found).values()];
}

/** The model of the file, when all stories of the last days started with another one. */
function unused({ repo, config, stories, changedAt, now }: AdviceFacts): ModelAdvice | undefined {
  const { agent } = config;
  const since = now - UNUSED_DAYS * DAY_MS;
  // A model that came a week ago had no time to be used.
  if (changedAt === undefined || changedAt > since) return undefined;
  const recent = stories.filter(
    ({ finishedAt }) => finishedAt === undefined || Date.parse(finishedAt) >= since,
  );
  const known = recent.flatMap(({ finishedAt, records }) => {
    const used = records.find(({ job }) => job === "implement")?.used;
    return finishedAt !== undefined && used?.model && used.runtime === agent.runtime
      ? [{ model: used.model, effort: used.effort }]
      : [];
  });
  if (known.length < ENOUGH) return undefined;
  // One without a name could have been this one.
  const isUsed = recent.some(
    ({ records, costs }) =>
      (records.length === 0 && costs.length > 0) ||
      records.some(({ used }) => !used?.model || used.model === agent.model),
  );
  if (isUsed) return undefined;
  const [most] = [...Map.groupBy(known, nameOf).values()].sort((a, b) => b.length - a.length);
  const to = most?.[0];
  const { models, efforts } = AGENT_GUIDE[agent.runtime];
  if (!most || !to || !models.some(({ id }) => id === to.model)) return undefined;
  if (to.effort !== null && !efforts.some(({ id }) => id === to.effort)) return undefined;
  const from = setupOf(agent);
  return {
    ...{ repo, part: "agent", why: "unused", from, to },
    title: `${repo} does not use ${agent.model}`,
    text: `It is in forge.yml, but no run used it in the last ${UNUSED_DAYS} days. Take ${nameOf(to)} instead: ${most.length} of the last ${known.length} finished stories started with it.`,
  };
}

const PLACES: Record<ModelPart, string> = {
  agent: "",
  later_rounds: " for the later rounds",
  review: " for the AI review",
};

/** A fact about the model, so this needs no stories. */
function old({ repo, config }: AdviceFacts, part: ModelPart, from: Setup): ModelAdvice | undefined {
  const { models } = AGENT_GUIDE[config.agent.runtime];
  const newer = newerThan(from.model, models);
  if (!newer) return undefined;
  return {
    ...{ repo, part, why: "old", from, to: { model: newer.id } },
    title: `${repo} uses an old model${PLACES[part]}`,
    text: `${from.model} has a newer version. Take ${newer.id} instead. Forge does not compare their prices, so look at them first.`,
  };
}

/** The model of the same family with a higher version. An unknown name gives nothing. */
export function newerThan(model: string, models: AgentModel[]): AgentModel | undefined {
  const own = versionOf(model);
  return (
    own &&
    models.find(({ id }) => {
      const other = versionOf(id);
      return other?.family === own.family && isLower(own.version, other.version);
    })
  );
}

/** "claude-3-5-sonnet-20241022" is version 3.5 of "claude sonnet". */
function versionOf(model: string) {
  const parts = model.split("-").filter((part) => !/^(\d{8}|latest)$/.test(part));
  const isNumber = (part: string) => /^\d+(\.\d+)*$/.test(part);
  const version = parts.filter(isNumber).flatMap((part) => part.split(".").map(Number));
  const family = parts.filter((part) => !isNumber(part)).join(" ");
  return version.length > 0 && family ? { family, version } : undefined;
}

function isLower(a: number[], b: number[]): boolean {
  const at = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).find(
    (i) => (a[i] ?? 0) !== (b[i] ?? 0),
  );
  return at !== undefined && (a[at] ?? 0) < (b[at] ?? 0);
}
