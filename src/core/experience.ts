import type { Config } from "./config.js";
import { addCosts } from "./cost.js";
import type { PastStory } from "./history.js";
import type { Kind } from "./kind.js";

type Agent = Config["agent"];

/** Finished stories that each of two setups needs. With fewer, luck could decide. */
export const ENOUGH_TO_LEARN = 10;
/** So many stories in a row that needed another round are not luck any more. */
export const FAILS = 3;

/** How a finished story went with the setup that it started with. */
export type Try = {
  kind: Kind;
  runtime: string;
  model: string | null;
  effort: string | null;
  /** All criteria were proven, and no agent worked on it again. */
  solved: boolean;
  /** Of the whole story, or `null` when a part of it is not known. */
  usd: number | null;
  criteria: number;
  /** `false` when it was closed without a merge. */
  merged: boolean;
  /** A later run has a higher number. */
  run: number;
};

/** What the finished stories say. One that did not say who did the work says nothing here. */
export function triesOf(stories: PastStory[]): Try[] {
  return stories
    .flatMap(({ state, kind, records, costs }): Try[] => {
      const work = records.filter(({ job, status }) => job === "implement" && status !== "asked");
      const [first] = work;
      if (!first?.used || first.status === null || first.criteria === null) return [];
      if (state !== "merged" && state !== "closed") return [];
      const { run, proven, criteria } = first;
      const { runtime, model, effort } = first.used;
      const solved = work.length === 1 && criteria > 0 && proven === criteria;
      const cost = addCosts(costs);
      const usd = costs.length > 0 && cost.whole ? cost.usd : null;
      return [
        { kind, runtime, model, effort, solved, usd, criteria, run, merged: state === "merged" },
      ];
    })
    .sort((a, b) => a.run - b.run);
}

/** The stories of a kind that started with this agent, the oldest first. */
export const triesWith = (tries: Try[], kind: Kind, agent: Agent): Try[] =>
  tries.filter((one) => one.kind === kind && isWith(one, agent));

/** If a story started with this agent, model and effort. */
export const isWith = ({ runtime, model, effort }: Try, agent: Agent): boolean =>
  runtime === agent.runtime &&
  model === agent.model &&
  effort === (("effort" in agent && agent.effort) || null);

/** If the last stories all needed another round. */
export const keepsFailing = (tries: Try[]): boolean =>
  tries.length >= FAILS && tries.slice(-FAILS).every(({ solved }) => !solved);

export type Comparison =
  /** How many stories with a known cost there are. */
  | { enough: false; cheap: number; current: number }
  | {
      enough: true;
      /** Solved as often in the first round, and cost less. */
      better: boolean;
      /** The most criteria of a story that the cheaper one solved. */
      size: number;
      /** What a story of the first one cost. */
      usd: number;
      numbers: string;
    };

export function compare(
  cheapTries: Try[],
  currentTries: Try[],
  [first, second] = ["the cheaper setup", "the one of forge.yml"],
): Comparison {
  const [cheap, current] = [sum(cheapTries), sum(currentTries)];
  if (cheap.count < ENOUGH_TO_LEARN || current.count < ENOUGH_TO_LEARN) {
    return { enough: false, cheap: cheap.count, current: current.count };
  }
  const say = ({ solved, count, mean }: typeof cheap) =>
    `${solved} of ${count} in the first round, for about $${mean.toFixed(2)} each`;
  return {
    enough: true,
    better:
      cheap.solved / cheap.count >= current.solved / current.count && cheap.mean < current.mean,
    size: cheap.size,
    usd: cheap.mean,
    numbers: `${first} solved ${say(cheap)}, and ${second} ${say(current)}`,
  };
}

function sum(tries: Try[]) {
  const known = tries.flatMap((one) => (one.usd === null ? [] : [{ ...one, usd: one.usd }]));
  const solved = known.filter((one) => one.solved);
  return {
    count: known.length,
    solved: solved.length,
    mean: known.reduce((all, { usd }) => all + usd, 0) / known.length,
    size: Math.max(0, ...solved.map(({ criteria }) => criteria)),
  };
}
