import { AGENT_GUIDE } from "./agent-guide.js";
import { type Config, laterAgentOf, parseConfig } from "./config.js";
import type { Kind } from "./kind.js";
import { protectedMatcher } from "./protected-paths.js";
import type { WorkItem } from "./work-item.js";

type Agent = Config["agent"];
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

/** Chooses with plain rules, so the same story and settings always give the same answer. */
export function chooseSetup(story: RoutedStory, settings: Settings): Choice {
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

  const careful = whyCareful(story, settings);
  if (careful) {
    const start = `${careful} So it never starts with the cheapest model.`;
    const isWeaker = models.length > 1 && later_rounds?.model === economy.model;
    const later = isWeaker ? undefined : later_rounds;
    return {
      level: "careful",
      setup: {
        agent: isCheapest ? withLimits(balanced, agent, (_, limit) => limit) : agent,
        ...(later && { later_rounds: later }),
      },
      reason: start,
    };
  }
  if (story.kind === "unknown") return file("Nothing says what kind of work this is.");
  if (!models.some(({ id }) => id === agent.model)) {
    return file("Forge does not know the model there, so it cannot say what is cheaper.");
  }
  if (isCheapest) return file("The model there is the cheapest one already.");
  const hard = HARD[story.kind];
  if (hard) return file(hard);
  const { criteria } = story;
  const files = pathsIn(story.readFirst).length;
  const characters = [story.story, ...criteria.map(({ text }) => text)].join("").length;
  const large = [
    ...(criteria.length > SMALL.criteria ? [`${criteria.length} criteria`] : []),
    ...(files > SMALL.files ? [`${files} named files`] : []),
    ...(characters > SMALL.characters ? ["a long text"] : []),
  ];
  if (large.length > 0) return file(`The story is not small: it has ${large.join(" and ")}.`);

  const start = `The story is small and clear, with ${count(criteria.length, "criterion", "criteria")} and ${count(files, "named file", "named files")}. So it starts cheap`;
  const cheap = withLimits(economy, agent, Math.min);
  // Only Claude Code gets more than one round.
  if (agent.runtime !== "claude-code") {
    return { level: "economy", setup: { agent: cheap }, reason: `${start}.` };
  }
  const later = laterAgentOf(settings);
  const effort = "effort" in later ? later.effort : undefined;
  return {
    level: "economy",
    setup: { agent: cheap, later_rounds: { model: later.model, ...(effort && { effort }) } },
    reason: `${start}, and a stronger setup solves what is left.`,
  };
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
function pathsIn(text: string): string[] {
  const words = text.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ").split(/[\s`"'<>(),;:]+/);
  const paths = words.map((word) => word.replace(/^(\.?\/)+|[.!?/]+$/g, ""));
  return [...new Set(paths.filter((path) => /[^/]\/[^/]|^\.\w|\w\.[a-z]\w{0,5}$/i.test(path)))];
}

/** The values with other limits. Each number of them has the same name in the file. */
function withLimits(
  values: Agent,
  file: Agent,
  choose: (value: number, limit: number) => number,
): Agent {
  const limits = new Map<string, unknown>(Object.entries(file));
  const agent = Object.entries(values).map(([key, value]) => {
    const limit = limits.get(key);
    return [
      key,
      typeof value === "number" && typeof limit === "number" ? choose(value, limit) : value,
    ];
  });
  return parseConfig(JSON.stringify({ agent: Object.fromEntries(agent) })).agent;
}

const count = (number: number, one: string, more: string) =>
  `${number} ${number === 1 ? one : more}`;
