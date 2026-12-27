import { expect, it } from "vitest";
import { ExplainedError } from "../core/failure.js";
import type { Story, StoryState } from "../core/stories.js";
import { createWatch } from "./watch.js";

const story = (number: number, state: StoryState): Story => ({
  number,
  state,
  title: "text of a person",
  url: "u",
  costs: [],
  records: [],
  kind: "unknown",
});

it("logs only what changed, and starts with a new repo without a restart", async () => {
  const lines: string[] = [];
  let repos = ["o/a"];
  let stories = [story(1, "running")];
  const round = createWatch({
    repos: () => repos,
    stories: async () => stories,
    log: (line) => lines.push(line),
  });
  const next = async () => {
    lines.length = 0;
    await round();
    return [...lines];
  };
  expect(await next()).toEqual(["o/a: watching 1 story"]);
  expect(await next()).toEqual([]);
  stories = [story(1, "review"), story(2, "waiting")];
  repos = ["o/a", "o/b"];
  expect(await next()).toEqual([
    "o/a #1 is ready to review",
    "o/a #2 waits for a run",
    "o/b: watching 2 stories",
  ]);
});

it("goes on after a problem, and logs it once", async () => {
  const lines: string[] = [];
  let problem: Error | undefined = new ExplainedError("Forge cannot reach GitHub.");
  const round = createWatch({
    repos: () => ["o/a", "o/b"],
    stories: async (repo) => {
      if (problem && repo === "o/a") throw problem;
      return [];
    },
    log: (line) => lines.push(line),
  });
  await round();
  await round();
  expect(lines).toEqual(["o/a: Forge cannot reach GitHub.", "o/b: watching 0 stories"]);
  problem = undefined;
  await round();
  expect(lines.slice(2)).toEqual(["o/a: watching 0 stories", "o/a: works again"]);
});
