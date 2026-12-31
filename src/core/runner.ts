import { RUNTIMES } from "./config.js";

/** Who a person wants for a story, before it starts. */
export const RUNNERS = ["forgedev", ...RUNTIMES] as const;
export type Runner = (typeof RUNNERS)[number];

/** On the issue, because only people who may change the repo can add a label. Its text says nothing. */
export const runnerLabel = (runner: Runner): string => `agent:${runner}`;

/** Two different ones say nothing clear, so they count as none. */
export function runnerIn(labels: string[]): Runner | undefined {
  const found = RUNNERS.filter((one) => labels.includes(runnerLabel(one)));
  return found.length === 1 ? found[0] : undefined;
}
