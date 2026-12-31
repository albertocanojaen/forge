import type { CriterionResult } from "./criteria.js";

/**
 * What kind of thing an open criterion is. `broken`: the product does not do it. `untested`: nobody
 * knows, because no test says so. `waits`: it needs another task first.
 */
export const OPEN_KINDS = ["broken", "untested", "waits"] as const;
export type OpenKind = (typeof OPEN_KINDS)[number];
/** What a person said about one criterion. `after` is the issue that it waits for. */
export type Choice = { id: string; kind: OpenKind; after?: number | undefined };
export type NewStory = { kind: OpenKind; ids: string[]; title: string; text: string };
/** A criterion that another story does now. */
export type Moved = { id: string; to: number };
type From = {
  number: number;
  title: string;
  pull: number;
  /** Its code is in the branch where a new story starts. */
  merged: boolean;
  criteria: Pick<CriterionResult, "id" | "text">[];
};

const TITLES: Record<OpenKind, string> = {
  broken: "Correct",
  untested: "Test",
  waits: "Finish",
};
const TASKS: Record<OpenKind, (from: string) => string> = {
  broken: (from) =>
    `A test says that these criteria of ${from} do not hold. Find the cause and correct it. When the test itself is wrong, correct only the test.`,
  untested: (from) =>
    `No test shows that these criteria of ${from} hold. Add only the tests that prove them. When such a test shows that the product is wrong, correct only that.`,
  waits: (from) =>
    `These criteria of ${from} needed another task first. That one is done now, so do what is left.`,
};

/** One story for each kind, with the same words of the criteria. */
export function followUps(from: From, choices: Choice[]): NewStory[] {
  return OPEN_KINDS.flatMap((kind) => {
    const chosen = choices.filter((one) => one.kind === kind);
    if (chosen.length === 0) return [];
    const ids = chosen.map(({ id }) => id);
    const texts = from.criteria.filter(({ id }) => ids.includes(id)).map(({ text }) => text);
    const blockers = [
      ...(from.merged ? [] : [from.number]),
      ...chosen.flatMap(({ after }) => after ?? []),
    ];
    const sections = [
      ["Story", TASKS[kind](`#${from.number} (${ids.join(", ")}, pull request #${from.pull})`)],
      ["Acceptance criteria", texts.map((text, i) => `- AC${i + 1}: ${text}`).join("\n")],
      ["Blocked by", [...new Set(blockers)].map((number) => `- #${number}`).join("\n")],
    ].filter(([, text]) => text);
    const text = sections.map(([name, content]) => `## ${name}\n\n${content}`).join("\n\n");
    return [{ kind, ids, title: `${TITLES[kind]}: ${from.title}`, text: `${text}\n` }];
  });
}

/** An issue that no run can start, because it has no criteria. A person refines it first. */
export function ideaOf({ number }: Pick<From, "number">, text: string) {
  const lines = text.trim().split(/\r\n?|[\n\u2028\u2029]/);
  const [first = ""] = lines;
  const short = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
  // As a quote, so that no line of it becomes a list of criteria.
  const quote = lines.map((line) => `> ${line}`.trimEnd()).join("\n");
  return {
    title: `Idea: ${short}`,
    body: `${quote}\n\nSomebody had this idea while looking at #${number}. Refine it before a run.\n`,
  };
}

/** The comment on the pull request, for people and for Forge. */
export const movedText = (ids: string[], to: number) =>
  `${ids.join(", ")} moved to #${to}. This pull request does not prove ${ids.length === 1 ? "it" : "them"}.\n\n<!-- forge:moved ${ids.join(" ")} #${to} -->`;

export function readMoved(comment: string): Moved[] {
  const [, ids = "", to] =
    /\n<!-- forge:moved (AC\d+(?: AC\d+)*) #(\d+) -->\s*$/.exec(comment) ?? [];
  return to ? ids.split(" ").map((id) => ({ id, to: Number(to) })) : [];
}
