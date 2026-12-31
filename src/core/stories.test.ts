import { expect, it } from "vitest";
import { type StoryProof, type StoryState, storyState } from "./stories.js";

const run = { url: "u", active: false, good: true };
const pull = { number: 2, url: "u", state: "OPEN" } as const;
const proof = (status: "proven" | "failed" | "no_proof", tests = "0 failed, 1 passed, 0 skipped") =>
  ({
    criteria: [{ id: "AC1", text: "x", status, tests: [], screenshots: [] }],
    tests,
    cost: "unknown",
    duration: "unknown",
  }) satisfies StoryProof;

it.each<[StoryState, string, Partial<Parameters<typeof storyState>[0]>]>([
  ["waiting", "nothing happened yet", {}],
  ["running", "a new run works on an old pull request", { run: { ...run, active: true }, pull }],
  ["stopped", "it has the label", { labels: ["forge:blocked"], run, pull }],
  ["stopped", "the run failed without a label", { run: { ...run, good: false } }],
  ["review", "all is proven", { run, pull, proof: proof("proven") }],
  ["check", "a criterion failed", { run, pull, proof: proof("failed") }],
  [
    "check",
    "AC1 of #414 a command of the project failed",
    { run, pull, proof: { ...proof("proven"), openChecks: ["pnpm lint"] } },
  ],
  [
    "review",
    "AC6 of #426 another story does what is open",
    { run, pull, proof: proof("no_proof"), moved: [{ id: "AC1", to: 9 }] },
  ],
  ["check", "another test failed", { pull, proof: proof("proven", "1 failed, 1 passed") }],
  ["check", "there is no proof", { run, pull }],
  ["check", "the proof has no criteria", { pull, proof: { ...proof("proven"), criteria: [] } }],
  ["merged", "a person merged it", { open: false, run, pull: { ...pull, state: "MERGED" } }],
  ["closed", "a person closed the pull request", { run, pull: { ...pull, state: "CLOSED" } }],
  ["closed", "a person closed the issue", { open: false }],
])("AC2 a story is %s when %s", (state, _why, facts) => {
  expect(storyState({ open: true, labels: [], ...facts })).toBe(state);
});
