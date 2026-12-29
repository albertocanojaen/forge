import type { Story, StoryState } from "../../../../src/core/stories.js";
import { useLoad } from "../api.js";

export const STATES: Record<StoryState, string> = {
  waiting: "Waiting for a run",
  running: "Running",
  stopped: "Stopped",
  check: "Not all proven",
  review: "Ready to review",
  merged: "Merged",
  closed: "Closed",
};

export const needsYou = ({ state }: Pick<Story, "state">) =>
  state === "stopped" || state === "check" || state === "review";

export const isWorking = ({ state }: Pick<Story, "state">) =>
  state === "running" || state === "waiting";

/** `open` is for the repo of the screen, where a run that ends must show soon. */
export const useStories = (repo: string, open: boolean) =>
  useLoad<{ stories: Story[] }>(`repos/${repo}/stories`, (found) => {
    const works = found?.stories.some(isWorking);
    // The server asks GitHub for everything only when something changed.
    if (open) return works ? 5 : 10;
    return works ? 10 : 30;
  });
