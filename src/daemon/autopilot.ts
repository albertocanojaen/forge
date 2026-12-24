import type { Autopilot } from "../core/autopilot.js";
import type { Decision, NextStory } from "../github/autopilot.js";
import type { StartResult } from "../github/starter.js";
import { textOf } from "./watch.js";

export type AutopilotOptions = {
  /** Read again in every round, so a change of a person counts without a restart. */
  settings: () => Autopilot[];
  decide: (settings: Autopilot) => Promise<Decision>;
  /** Adds the label. All checks of the gate still count. */
  start: (repo: string, story: NextStory) => Promise<StartResult | undefined>;
  /** Writes down that only a person can start this repo again. */
  stop: (repo: string) => void;
  log: (line: string) => void;
};

/** Starts at most one story for each repo in a round. Gives a function that never rejects. */
export function createAutopilot({ settings, decide, start, stop, log }: AutopilotOptions) {
  const said = new Map<string, string>();
  /** The same reason is logged once. */
  const say = (repo: string, text: string) => {
    if (said.get(repo) !== text) log(`${repo}: ${text}`);
    said.set(repo, text);
  };
  return async function round(): Promise<void> {
    let all: Autopilot[];
    try {
      all = settings();
    } catch {
      // The watch says already what is wrong with the file.
      return;
    }
    for (const one of all) {
      const { repo } = one;
      try {
        const { next, why, stopped } = await decide(one);
        if (stopped && !one.stopped) stop(repo);
        if (!next) {
          say(repo, `nothing starts by itself. ${why}`);
          continue;
        }
        const result = await start(repo, next);
        say(
          repo,
          result?.error
            ? `#${next.number} did not start. ${result.error}`
            : `#${next.number} started by itself`,
        );
      } catch (error) {
        say(repo, textOf(error));
      }
    }
  };
}
