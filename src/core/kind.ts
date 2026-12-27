/**
 * What kind of work a story can be, with the words for it in labels and in front of titles, such as
 * "fix: …". When a story has labels for two kinds, the first one here counts. "security" is not here,
 * because it often says who has to review a story.
 */
const WORDS = {
  bug: ["bug", "bugfix", "fix", "hotfix", "regression"],
  performance: ["performance", "perf"],
  refactor: ["refactor", "refactoring", "tech-debt"],
  feature: ["feature", "feat", "enhancement"],
  tests: ["tests", "test", "testing"],
  docs: ["docs", "doc", "documentation"],
  chore: ["chore", "maintenance", "dependencies", "deps", "build", "ci"],
} as const;

export type Kind = keyof typeof WORDS | "unknown";
export const KINDS = Object.keys(WORDS) as (keyof typeof WORDS)[];

/** The label for a kind that a person names. The first three are in every new repo of GitHub. */
export const KIND_LABELS: Record<Exclude<Kind, "unknown">, string> = {
  ...{ bug: "bug", feature: "enhancement", docs: "documentation" },
  ...{ performance: "performance", refactor: "refactor", tests: "tests", chore: "chore" },
};

/** Only verbs that say one kind. "Add" can be a page, a test or a text, so it says nothing. */
const VERBS = new Map<string, Kind>([
  ["fix", "bug"],
  ["refactor", "refactor"],
  ["document", "docs"],
]);

const kindFor = (words: string[]): Kind | undefined =>
  KINDS.find((kind) => words.some((word) => (WORDS[kind] as readonly string[]).includes(word)));

/** Without a guess: when neither the labels nor the title say it, the kind is "unknown". */
export function kindOf({ title, labels }: { title: string; labels: string[] }): Kind {
  // Such as "bug", "kind:bug", "type/bug" and "Type: Bug".
  const named = labels.map((label) => label.toLowerCase().replace(/^(kind|type)\s*[:/]\s*/, ""));
  const byLabel = kindFor(named);
  if (byLabel) return byLabel;
  // A plan can put its milestone first, such as "M4 · Fix the total".
  const text = title
    .toLowerCase()
    .replace(/^m\d+ · /, "")
    .trim();
  const [, prefix] = /^([a-z-]+)(?:\([^)]*\))?!?:\s/.exec(text) ?? [];
  const [verb = ""] = text.split(/\s/, 1);
  return (prefix && kindFor([prefix])) || VERBS.get(verb) || "unknown";
}
