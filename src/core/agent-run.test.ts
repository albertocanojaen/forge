import { expect, it } from "vitest";
import { buildPrompt } from "./agent-run.js";
import { parseConfig } from "./config.js";

const task = {
  ...{ issue: 1, title: "x", story: "", readFirst: "", outOfScope: "", baseSha: "0".repeat(40) },
  criteria: [{ id: "AC1", text: "x" }],
};

it("AC3 of #146 gives the agent the restrictions with its task", () => {
  const rule = "The page never uses @app/db.";
  const config = parseConfig(JSON.stringify({ restrictions: [{ id: "page-apart", rule }] }));
  const prompt = buildPrompt(task, config);
  // Without the "@", which would make Claude Code attach a file.
  expect(prompt).toContain("  - page-apart: The page never uses \\u0040app/db.\n- End with");
  expect(buildPrompt(task, parseConfig(""))).not.toContain("restrictions");
});

it("AC6 of #288 names the checks of the project, and only when there are some", () => {
  const config = parseConfig(JSON.stringify({ app: { checks: ["pnpm --filter @app/web build"] } }));
  expect(buildPrompt(task, config)).toContain("--filter \\u0040app/web build");
  expect(buildPrompt(task, parseConfig(""))).not.toContain("After the tests");
});

it("AC1 of #361 lets the agent add a package and say why, but not where nothing updates the lockfile", () => {
  const prompt = buildPrompt(task, parseConfig(""));
  expect(prompt).toContain('with "latest" as its version');
  expect(prompt).toContain("name each new package and why it is needed");
  const local = buildPrompt(task, parseConfig(""), undefined, false);
  expect(local).toContain("You cannot add packages.");
  expect(local).not.toContain("latest");
});

it("AC1 to AC3 of #422 asks a run that goes on only for the small change", () => {
  const first = buildPrompt(task, parseConfig(""));
  expect(first).toContain("tests that the repo has already do not count");
  expect(first).not.toContain("smallest change");
  // After a message of a person, and in a later round.
  for (const findings of [[], ["This command failed: pnpm lint"]]) {
    const later = buildPrompt(task, parseConfig(""), findings);
    expect(later).toContain("The tests of your earlier work count, so do not write them again.");
    expect(later).not.toContain("do not count");
    expect(later).toContain("Take the smallest change that solves it");
    expect(later).toContain("add no feature, test, package or refactoring that nobody asked for");
  }
});

it("AC1 AC5 of #424 tells the agent that Forge formats its files, only when it does", () => {
  const config = parseConfig("app: { format: pnpm run format }\n");
  expect(buildPrompt(task, config)).toContain('formats the files that you changed with "pnpm run');
  // Nothing formats them on the computer of a person.
  expect(buildPrompt(task, config, undefined, false)).not.toContain("formats the files");
  expect(buildPrompt(task, parseConfig(""))).not.toContain("formats the files");
});
