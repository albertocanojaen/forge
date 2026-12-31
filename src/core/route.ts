import { AGENT_GUIDE } from "./agent-guide.js";
import { type Config, laterAgentOf } from "./config.js";
import {
  compare,
  ENOUGH_TO_LEARN,
  FAILS,
  keepsFailing,
  type Try,
  triesWith,
} from "./experience.js";
import type { Kind } from "./kind.js";
import { protectedMatcher } from "./protected-paths.js";
import { withLimits } from "./start-setup.js";
import type { WorkItem } from "./work-item.js";

type Settings = Pick<Config, "agent" | "later_rounds" | "guardrails" | "restrictions">;
export type RoutedStory = { kind: Kind } & Pick<
  WorkItem,
  "title" | "story" | "criteria" | "readFirst"
>;

/** What ForgeDev suggests. The reviewer stays the one of `forge.yml`. */
export type Choice = {
  /** "careful" is the setup of the file, but never with the cheapest model. */
  level: "economy" | "file" | "careful";
  /** With its limits, which are never above those of the file. */
  setup: Pick<Config, "agent" | "later_rounds">;
  /** For a person, without any text of the story. */
  reason: string;
};

/** What a small story has at most. "characters" is of its text and criteria together. */
const SMALL = { criteria: 3, files: 3, characters: 2_000 };
/** A mistake in this work is easy to miss, also when the story is short. */
const HARD: Partial<Record<Kind, string>> = {
  performance: "Work on performance is rarely small.",
  refactor: "A refactoring often changes more than the story names.",
};
/** A word too many here only costs a little money, and one too few can cost much more. */
const CAREFUL: [about: string, words: RegExp][] = [
  [
    "payments",
    /\b(pay|pays|paid|paying|payments?|payouts?|checkout|billing|invoices?|refunds?|subscriptions?|credit cards?|stripe|paypal)\b/i,
  ],
  [
    "access",
    /\b(access|auth|oauth|authenticat\w*|authoriz\w*|authoris\w*|log-?ins?|log in|sign-?in|sign in|passwords?|permissions?|roles?|admins?|sessions?|tokens?|secrets?|credentials?|security)\b/i,
  ],
  ["migrations", /\b(migrations?|migrat(e|es|ed|ing)|schemas?)\b/i],
];

/**
 * Chooses with plain rules, or with what the finished stories of these repos say when there are
 * enough. The same story, settings and stories always give the same answer.
 */
export function chooseSetup(story: RoutedStory, settings: Settings, tries: Try[] = []): Choice {
  const { agent, later_rounds } = settings;
  const { models, presets } = AGENT_GUIDE[agent.runtime];
  const [economy, balanced] = presets.map(({ values }) => values);
  const file = (reason: string): Choice => ({
    level: "file",
    setup: { agent, ...(later_rounds && { later_rounds }) },
    reason: `${reason} So it gets the setup of forge.yml.`,
  });
  if (!economy || !balanced) return file("Forge has no other setup for this agent.");
  // Copilot has only one name for all its models.
  const isCheapest = models.length > 1 && agent.model === economy.model;
  const careful = (reason: string): Choice => {
    const isWeaker = models.length > 1 && later_rounds?.model === economy.model;
    const later = isWeaker ? undefined : later_rounds;
    return {
      level: "careful",
      setup: {
        agent: isCheapest ? withLimits(balanced, agent, (_, limit) => limit) : agent,
        ...(later && { later_rounds: later }),
      },
      reason: `${reason} So it never starts with the cheapest model.`,
    };
  };

  // Before all numbers, because no statistics may change it.
  const sensitive = whyCareful(story, settings);
  if (sensitive) return careful(sensitive);
  if (story.kind === "unknown") return file("Nothing says what kind of work this is.");
  if (!models.some(({ id }) => id === agent.model)) {
    return file("Forge does not know the model there, so it cannot say what is cheaper.");
  }
  const current = triesWith(tries, story.kind, agent);
  const failing = `The last ${FAILS} stories of this kind with the cheaper setup all needed another round.`;
  if (isCheapest) {
    return keepsFailing(current)
      ? careful(failing)
      : file("The model there is the cheapest one already.");
  }

  const cheap = withLimits(economy, agent, Math.min);
  const cheapTries = triesWith(tries, story.kind, cheap);
  if (keepsFailing(cheapTries)) return file(failing);
  const start = (reason: string) => startCheap(cheap, settings, reason);
  const learned = compare(cheapTries, current);
  // Small stories say nothing about a larger one.
  if (learned.enough && learned.better && story.criteria.length <= learned.size) {
    return start(`Of the finished stories of this kind, ${learned.numbers}.`);
  }
  const { small, why } = judgeSize(story);
  const choice = small ? start(why) : file(why);
  if (learned.enough) return choice;
  const note = `Fixed rules decided, because a comparison needs ${ENOUGH_TO_LEARN} finished stories of this kind for each setup, and there are ${learned.cheap} and ${learned.current}.`;
  return { ...choice, reason: `${choice.reason} ${note}` };
}

function startCheap(cheap: Config["agent"], settings: Settings, reason: string): Choice {
  // Only Claude Code can have a stronger setup for the later rounds.
  if (cheap.runtime !== "claude-code") {
    return { level: "economy", setup: { agent: cheap }, reason: `${reason} So it starts cheap.` };
  }
  const later = laterAgentOf(settings);
  const effort = "effort" in later ? later.effort : undefined;
  return {
    level: "economy",
    setup: { agent: cheap, later_rounds: { model: later.model, ...(effort && { effort }) } },
    reason: `${reason} So it starts cheap, and a stronger setup solves what is left.`,
  };
}

/** If a story may be a trial at all: a mistake in it is easy to see, and later rounds can solve it. */
export const isSafe = (story: RoutedStory, settings: Settings): boolean =>
  settings.agent.runtime === "claude-code" &&
  story.kind !== "unknown" &&
  !HARD[story.kind] &&
  !whyCareful(story, settings);

/** "careful" also when nothing says the kind. Only a small story is a good one to learn from. */
export function sizeOf(story: RoutedStory, settings: Settings): "careful" | "small" | "large" {
  if (story.kind === "unknown" || whyCareful(story, settings)) return "careful";
  return judgeSize(story).small ? "small" : "large";
}

/** The cheapest setup for a safe story, while too few stories of its kind had it. */
export function tryCheaper(
  story: RoutedStory,
  settings: Settings,
  tries: Try[],
): Choice | undefined {
  const { agent } = settings;
  const { models, presets } = AGENT_GUIDE[agent.runtime];
  const [economy] = presets.map(({ values }) => values);
  if (!economy || !isSafe(story, settings)) return undefined;
  if (!models.some(({ id }) => id === agent.model) || agent.model === economy.model) {
    return undefined;
  }
  const cheap = withLimits(economy, agent, Math.min);
  const before = triesWith(tries, story.kind, cheap);
  const known = before.filter(({ usd }) => usd !== null).length;
  if (known >= ENOUGH_TO_LEARN || keepsFailing(before)) return undefined;
  return startCheap(
    cheap,
    settings,
    `This is a trial: ${known} finished stories of this kind had the cheaper setup, and ForgeDev needs ${ENOUGH_TO_LEARN} to learn from them.`,
  );
}

/** If the text says that a story is small and clear, and why. */
function judgeSize({ kind, story, criteria, readFirst }: RoutedStory) {
  const hard = HARD[kind];
  if (hard) return { small: false, why: hard };
  const files = pathsIn(readFirst).length;
  const characters = [story, ...criteria.map(({ text }) => text)].join("").length;
  const large = [
    ...(criteria.length > SMALL.criteria ? [`${criteria.length} criteria`] : []),
    ...(files > SMALL.files ? [`${files} named files`] : []),
    ...(characters > SMALL.characters ? ["a long text"] : []),
  ];
  if (large.length > 0) {
    return { small: false, why: `The story is not small: it has ${large.join(" and ")}.` };
  }
  const has = `${count(criteria.length, "criterion", "criteria")} and ${count(files, "named file", "named files")}`;
  return { small: true, why: `The story is small and clear, with ${has}.` };
}

function whyCareful(
  { title, story, criteria, readFirst }: RoutedStory,
  { guardrails, restrictions }: Settings,
): string | undefined {
  const text = [title, story, ...criteria.map((one) => one.text), readFirst].join("\n");
  const paths = pathsIn(text);
  if (paths.some(protectedMatcher(guardrails.protected_paths))) {
    return "The story names a protected path.";
  }
  const frozen = restrictions.flatMap(({ checks = [] }) =>
    checks.flatMap((check) => (check.kind === "frozen" ? check.files : [])),
  );
  if (paths.some(protectedMatcher(frozen))) {
    return "The story names files that a restriction of the project keeps as they are.";
  }
  const about = CAREFUL.flatMap(([name, words]) => (words.test(text) ? [name] : []));
  return about.length > 0 ? `The story has words for ${about.join(" and ")}.` : undefined;
}

/** What looks like a file or folder in a text, each one once. */
export function pathsIn(text: string): string[] {
  const words = text.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ").split(/[\s`"'<>(),;:]+/);
  const paths = words.map((word) => word.replace(/^(\.?\/)+|[.!?/]+$/g, ""));
  return [...new Set(paths.filter((path) => /[^/]\/[^/]|^\.\w|\w\.[a-z]\w{0,5}$/i.test(path)))];
}

const count = (number: number, one: string, more: string) =>
  `${number} ${number === 1 ? one : more}`;
