import { expect, it } from "vitest";
import type { Autopilot } from "../core/autopilot.js";
import { ExplainedError } from "../core/failure.js";
import type { Decision } from "../github/autopilot.js";
import { createAutopilot } from "./autopilot.js";

const of = (repo: string): Autopilot => ({
  ...{ repo, goal: "Sprint 1", max_per_day: 10, max_open_pulls: 2 },
  ...{ since: "2026-03-02T00:00:00Z", stopped: false, approved: [] },
});

it("AC1 AC2 AC3 of #73 start one story for each repo, and say once why not", async () => {
  const lines: string[] = [];
  const started: string[] = [];
  const stopped: string[] = [];
  const next = { number: 3, title: "text of a person", digest: "d" };
  const answers: Record<string, () => Decision> = {
    "o/a": () => ({ next, unapproved: [] }),
    "o/b": () => ({ why: "Two runs failed.", stopped: true, unapproved: [] }),
    "o/c": () => {
      throw new ExplainedError("Forge cannot reach GitHub.");
    },
    "o/d": () => ({ next, unapproved: [] }),
  };
  const round = createAutopilot({
    settings: () => Object.keys(answers).map(of),
    decide: async ({ repo }) => answers[repo]?.() ?? { unapproved: [] },
    start: async (repo, { number }) => {
      started.push(`${repo}#${number}`);
      return { repo, number, ...(repo === "o/d" && { error: "It has 2 of 2 runs." }) };
    },
    stop: (repo) => stopped.push(repo),
    log: (line) => lines.push(line),
  });
  await round();
  expect(started).toEqual(["o/a#3", "o/d#3"]);
  expect(stopped).toEqual(["o/b"]);
  const all = [
    "o/a: #3 started by itself",
    "o/b: nothing starts by itself. Two runs failed.",
    "o/c: Forge cannot reach GitHub.",
    "o/d: #3 did not start. It has 2 of 2 runs.",
  ];
  expect(lines).toEqual(all);
  await round();
  expect(lines).toEqual(all);
});
