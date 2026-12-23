import { expect, it } from "vitest";
import { parse } from "yaml";
import { flowWorkflows, NEW_BRANCHES, routeOf } from "./merges.js";

it.each([
  ["feature/x", "develop", "squash", "work"],
  ["forge/issue-3", "develop", "squash", "work"],
  ["main", "develop", "merge", "sync"],
  ["develop", "main", "merge", "release"],
  ["hotfix/price", "main", "merge", "hotfix"],
  ["feature/b", "feature/a", "squash", "work"],
])("AC1 of #144 merges %s into %s with %s", (head, base, method, kind) => {
  expect(routeOf({ base, head }, NEW_BRANCHES)).toMatchObject({ method, kind });
});

it("AC1 AC2 of #144 refuses other branches, and branches of a fork, on main", () => {
  for (const pull of [{ head: "feature/x" }, { head: "develop", fromFork: true }]) {
    expect(routeOf({ base: "main", ...pull }, NEW_BRANCHES)).toEqual({
      problem: expect.stringContaining("Send this to develop."),
    });
  }
  expect(routeOf({ base: "develop", head: "main", fromFork: true }, NEW_BRANCHES)).toMatchObject({
    method: "squash",
  });
});

it("squashes everything in a repo with one branch", () => {
  expect(routeOf({ base: "main", head: "develop" }, { work: "main" })).toMatchObject({
    method: "squash",
  });
});

/** The part of the expressions of GitHub that the check uses. */
function nameFor(base: string, head: string, fork = false): string {
  const workflow = parse(flowWorkflows()[0]?.content ?? "");
  const code = workflow.jobs.button.name.slice(3, -2);
  const github = {
    base_ref: base,
    head_ref: head,
    repository: "o/r",
    event: { pull_request: { head: { repo: { full_name: fork ? "x/r" : "o/r" } } } },
  };
  const startsWith = (text: string, start: string) => text.startsWith(start);
  return new Function("github", "startsWith", `return ${code}`)(github, startsWith);
}

it("AC2 of #144 names the button that the page would use", () => {
  for (const base of ["develop", "main", "feature/a"]) {
    for (const head of ["feature/x", "main", "develop", "hotfix/a", "forge/issue-1"]) {
      for (const fromFork of [false, true]) {
        if (base === head && !fromFork) continue;
        const route = routeOf({ base, head, fromFork }, NEW_BRANCHES);
        const name =
          "problem" in route
            ? "Send this to develop"
            : route.method === "merge"
              ? 'Use "Create a merge commit"'
              : 'Use "Squash and merge"';
        expect(nameFor(base, head, fromFork), `${head} into ${base}`).toBe(name);
      }
    }
  }
});
