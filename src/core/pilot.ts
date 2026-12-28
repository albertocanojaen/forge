import { addCosts, type Cost, CREDITS_PER_USD, costText } from "./cost.js";
import type { RunRecord, Tools } from "./run-record.js";

/** Where the work happened. A hybrid run worked on a computer, and CI tested the same commit. */
export const WAYS = {
  ci: "In CI",
  local: "On this computer",
  hybrid: "On this computer, and tested in CI again",
} as const;
export type Way = keyof typeof WAYS;

/** One attempt at a story, from either place. `null` always means that nobody knows. */
export type PilotRun = {
  way: Way;
  /** Repo and number, only to count the stories. */
  story: string;
  run: number;
  attempt: number;
  /** From the start of the run until the first work on it. */
  queueMs: number | null;
  /** How long Forge worked, without the time that it waited for a person. */
  workMs: number | null;
  records: RunRecord[];
  /** It stopped before an agent worked, so it has no record and cost nothing. */
  free?: boolean;
};

/** The middle one, and how many are known. */
export type Middle = { ms: number | null; known: number };
export type WaySummary = {
  way: Way;
  stories: number;
  runs: number;
  /** Runs of a story after its first one. A later round of the same run is none. */
  retries: number;
  queue: Middle;
  work: Middle;
  /** Runs whose first round proved every criterion, of those where that is known. */
  firstPass: { proven: number; of: number };
  /** Units that nobody can add up. Each is `null` when no agent used it. */
  spent: {
    usd: Cost | null;
    credits: Cost | null;
    steps: { count: number; whole: boolean } | null;
  };
  /** Work of agents without a record, or without the name of the agent, so not even the unit is known. */
  unknown: number;
  /** What the tests ran with, the most used first. */
  tools: { name: string; runs: number }[];
};

/** One summary for each way that was used. Both places go through this, with the same records. */
export function summarizeWays(runs: PilotRun[]): WaySummary[] {
  return (Object.keys(WAYS) as Way[]).flatMap((way) => {
    const own = runs.filter((one) => one.way === way);
    return own.length > 0 ? [summarizeWay(way, own)] : [];
  });
}

function summarizeWay(way: Way, runs: PilotRun[]): WaySummary {
  const stories = new Set(runs.map(({ story }) => story)).size;
  const first = runs.flatMap(({ records }) =>
    records.filter(
      ({ job, round, proven, criteria }) =>
        job === "implement" && round === 1 && proven !== null && criteria !== null && criteria > 0,
    ),
  );
  return {
    ...{ way, stories, runs: runs.length, retries: runs.length - stories },
    queue: middleOf(runs.map(({ queueMs }) => queueMs)),
    work: middleOf(runs.map(({ workMs }) => workMs)),
    firstPass: {
      proven: first.filter(({ proven, criteria }) => proven === criteria).length,
      of: first.length,
    },
    ...spentBy(runs),
    tools: toolsOf(runs),
  };
}

function middleOf(all: (number | null)[]): Middle {
  const known = all.filter((one) => one !== null).sort((a, b) => a - b);
  const [low, high] = [known[Math.ceil(known.length / 2) - 1], known[known.length >> 1]];
  const ms = low === undefined || high === undefined ? null : Math.round((low + high) / 2);
  return { ms, known: known.length };
}

function spentBy(runs: PilotRun[]): Pick<WaySummary, "spent" | "unknown"> {
  const all = runs.flatMap(({ records }) => records);
  const free = ({ usd, whole }: RunRecord) => usd === 0 && whole;
  const named = all.filter(({ used }) => used);
  const costs = (of: RunRecord[]) => (of.length > 0 ? addCosts(of) : null);
  // Forge writes credits down as dollars, but nobody pays them as such.
  const credits = costs(named.filter(({ used }) => used?.runtime === "copilot"));
  const stepped = named.filter(({ used }) => used?.runtime === "opencode");
  return {
    spent: {
      usd: costs(named.filter(({ used }) => used?.runtime !== "copilot")),
      credits: credits && { ...credits, usd: credits.usd * CREDITS_PER_USD },
      steps:
        stepped.length > 0
          ? {
              count: stepped.reduce((sum, { steps = 0 }) => sum + steps, 0),
              whole: stepped.every(({ steps }) => steps !== undefined),
            }
          : null,
    },
    unknown:
      runs.filter(({ free, records }) => !free && !records.some(({ job }) => job === "implement"))
        .length + all.filter((one) => !one.used && !free(one)).length,
  };
}

function toolsOf(runs: PilotRun[]): WaySummary["tools"] {
  const names = runs.map(({ records }) => {
    const tools = records.findLast(({ job }) => job === "implement")?.tools;
    const { node, manager, fingerprint } = tools ?? {};
    if (!node && !manager) return "unknown";
    const environment = fingerprint
      ? `environment ${fingerprint.slice(0, 12)}`
      : "environment unknown";
    return `Node ${node ?? "unknown"}, ${manager ?? "package manager unknown"}, ${environment}`;
  });
  return [...Map.groupBy(names, (name) => name)]
    .map(([name, all]) => ({ name, runs: all.length }))
    .sort((a, b) => b.runs - a.runs || (a.name < b.name ? -1 : 1));
}

/** The tools of two results for the same commit. `same` is `null` when one of them is not known. */
export function compareTools(here: Tools | undefined, ci: Tools | undefined) {
  const names = { node: "Node", manager: "Package manager", fingerprint: "Environment" } as const;
  return (Object.keys(names) as (keyof typeof names)[]).map((key) => {
    const [a, b] = [here?.[key] ?? null, ci?.[key] ?? null];
    const text = (value: string | null) => value?.slice(0, 70) ?? "unknown";
    return {
      ...{ name: names[key], here: text(a), ci: text(b) },
      same: a === null || b === null ? null : a === b,
    };
  });
}

const plural = (count: number, one: string, more = `${one}s`) =>
  `${count} ${count === 1 ? one : more}`;
function timeText({ ms, known }: Middle, of: number): string {
  if (ms === null) return "unknown";
  const seconds = Math.round(ms / 1000);
  const text = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${text} (median, known for ${known} of ${of})`;
}

/** For a terminal. It gives counts and no percentages, because a pilot has few runs. */
export function wayText(one: WaySummary): string {
  const { spent, firstPass, runs } = one;
  const { credits, steps } = spent;
  const least = (whole: boolean) => (whole ? "" : "at least ");
  const lines = [
    `Waited: ${timeText(one.queue, runs)}`,
    `Worked: ${timeText(one.work, runs)}`,
    `All proven in the first round: ${firstPass.of > 0 ? `${firstPass.proven} of ${firstPass.of}` : "unknown"}`,
    spent.usd && `Dollars: ${costText(spent.usd)}`,
    credits &&
      `AI credits: ${credits.usd === 0 && !credits.whole ? "unknown" : `${least(credits.whole)}${Number(credits.usd.toFixed(1))}`}`,
    steps &&
      `Steps: ${steps.count === 0 && !steps.whole ? "unknown" : `${least(steps.whole)}${steps.count}`}`,
    one.unknown > 0 && `Cost unknown: ${plural(one.unknown, "time")} that an agent worked`,
    ...one.tools.map(({ name, runs }) => `Tools: ${name} (${plural(runs, "run")})`),
  ].filter(Boolean);
  const head = `${plural(runs, "run")} of ${plural(one.stories, "story", "stories")}, ${plural(one.retries, "retry", "retries")}`;
  return [`${WAYS[one.way]}: ${head}`, ...lines.map((line) => `  ${line}`)].join("\n");
}
