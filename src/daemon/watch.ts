import { ExplainedError } from "../core/failure.js";
import type { Story, StoryState } from "../core/stories.js";

const WORDS: Record<StoryState, string> = {
  waiting: "waits for a run",
  running: "is running",
  stopped: "stopped and needs you",
  check: "has a pull request, but not everything is proven",
  review: "is ready to review",
  merged: "is merged",
  closed: "is closed",
};

export type WatchOptions = {
  /** Read again in every round, so a new repo counts without a restart. */
  repos: () => string[];
  stories: (repo: string) => Promise<Story[]>;
  log: (line: string) => void;
};

/**
 * The work of the service: looks at the repos and logs what changed. It starts no runs. Gives a
 * function for one round, which never rejects.
 */
export function createWatch({ repos, stories, log }: WatchOptions) {
  const known = new Map<string, Map<number, StoryState>>();
  const problems = new Map<string, string>();
  /** The same problem is logged once, and also when it is over. */
  function report(place: string, problem: string | undefined) {
    const before = problems.get(place);
    if (problem === before) return;
    if (problem === undefined) problems.delete(place);
    else problems.set(place, problem);
    log(problem === undefined ? `${place}: works again` : `${place}: ${problem}`);
  }
  // Another message can have text that is not from Forge.
  const textOf = (error: unknown) =>
    error instanceof ExplainedError
      ? error.message
      : JSON.stringify(error instanceof Error ? error.message : String(error));

  return async function round(): Promise<void> {
    let names: string[];
    try {
      names = repos();
      report("The list of repos", undefined);
    } catch (error) {
      report("The list of repos", textOf(error));
      return;
    }
    for (const repo of known.keys()) if (!names.includes(repo)) known.delete(repo);
    for (const repo of names) {
      try {
        const now = new Map((await stories(repo)).map(({ number, state }) => [number, state]));
        const before = known.get(repo);
        if (!before) log(`${repo}: watching ${now.size} ${now.size === 1 ? "story" : "stories"}`);
        for (const [number, state] of now) {
          if (before && before.get(number) !== state) log(`${repo} #${number} ${WORDS[state]}`);
        }
        known.set(repo, now);
        report(repo, undefined);
      } catch (error) {
        report(repo, textOf(error));
      }
    }
  };
}
