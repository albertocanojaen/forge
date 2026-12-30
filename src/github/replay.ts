import { type OldStory, type Replay, replay, verdict } from "../core/replay.js";
import type { Api } from "./api.js";
import { readHistory } from "./history.js";
import { readRun } from "./starter.js";
import { knowsForgeDev } from "./suggest.js";

/** What the choices of ForgeDev had cost on the finished stories of these repos. It only reads. */
export async function readReplay(
  api: Api,
  repos: string[],
  since: Date,
): Promise<Replay & { complete: boolean }> {
  const found = await Promise.all(
    repos.map(async (repo) => {
      const [{ config }, history] = await Promise.all([
        readRun(api, repo),
        readHistory(api, repo, since),
      ]);
      const done = history.stories.filter(({ state }) => state === "merged" || state === "closed");
      return {
        stories: done.map((story): OldStory => ({ repo, story, config })),
        complete: history.complete,
      };
    }),
  );
  return {
    ...replay(found.flatMap(({ stories }) => stories)),
    complete: found.every(({ complete }) => complete),
  };
}

/** What a person reads before ForgeDev may choose by itself. */
export type ChoiceState = {
  /** Of `forge replay`, or what is missing for one. */
  verdict: string;
  /** `false` when the Forge of the workflow is too old to know these settings. */
  isKnown: boolean;
};
const DAYS = 90;

export async function readChoice(api: Api, repo: string, now: number): Promise<ChoiceState> {
  const [{ forge }, found] = await Promise.all([
    readRun(api, repo),
    readReplay(api, [repo], new Date(now - DAYS * 24 * 60 * 60 * 1_000)),
  ]);
  return {
    verdict: verdict(found.forgedev, found.file),
    isKnown: await knowsForgeDev(api, forge),
  };
}
