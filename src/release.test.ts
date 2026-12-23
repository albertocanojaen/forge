import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

/** The script that chooses what production gets, with a GitHub that a test describes. */
const file = "templates/product/base/.github/workflows/production.yml";
const workflow = parse(readFileSync(join(import.meta.dirname, "..", file), "utf8"));
const script: string = workflow.jobs.choose.steps[0].run;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-release-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

type Fake = { parents?: string[]; trees?: Record<string, string>; good?: string; all?: string };
function choose(fake: Fake, input?: string) {
  const gh = `#!/usr/bin/env node
const { parents = [], trees = {}, good = "", all = good } = ${JSON.stringify(fake)};
const args = process.argv.slice(2).join(" ");
const say = (text) => console.log(text ?? "");
if (args.includes("/commits/")) {
  const id = /commits\\/(\\w+)/.exec(args)[1];
  if (args.includes("tree.sha")) say(trees[id]);
  else say(parents[args.includes("parents[1]") ? 1 : 0]);
} else if (args.startsWith("run list")) say(args.includes("--status success") ? good : all);
else if (args.includes("/artifacts")) say(args.includes("/12/") ? "release\\ndeployed-staging" : "release");
else say(args.includes("/99") ? ".github/workflows/ci.yml develop" : ".github/workflows/release.yml develop");
`;
  writeFileSync(join(folder, "gh"), gh);
  chmodSync(join(folder, "gh"), 0o755);
  const output = join(folder, "output");
  writeFileSync(output, "");
  const { status, stdout } = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      PATH: `${folder}:${process.env.PATH}`,
      GITHUB_EVENT_NAME: input === undefined ? "push" : "workflow_dispatch",
      GITHUB_OUTPUT: output,
      GITHUB_SHA: "aaa",
      GH_REPO: "o/r",
      RUN: input ?? "",
    },
  });
  return { status, stdout, output: readFileSync(output, "utf8").trim() };
}
const release = { parents: ["old", "dev"], trees: { aaa: "t1", dev: "t1" } };

it("AC6 of #144 gives production the images that worked on staging", () => {
  expect(choose({ ...release, good: "12" })).toMatchObject({ status: 0, output: "run=12" });
});

it("AC6 of #144 builds a hotfix, which was not on staging", () => {
  const other = { parents: ["old", "fix"], trees: { aaa: "t1", fix: "t2" } };
  expect(choose(other)).toMatchObject({ status: 0, output: "build=true" });
  expect(choose(release)).toMatchObject({ status: 0, output: "build=true" });
});

it.each<[string, Fake, string | undefined, string]>([
  ["a squash", { parents: ["old"] }, undefined, "This is not a merge commit"],
  [
    "a release that fails on staging",
    { ...release, all: "11" },
    undefined,
    "does not work on staging",
  ],
  ["a release without a server", { ...release, good: "11" }, undefined, "was never on a server"],
  ["a run of another workflow", {}, "99", "is not a release"],
  ["another text", {}, "1; rm", "not the number of a run"],
])("does not deploy %s", (_, fake, input, reason) => {
  const { status, stdout, output } = choose(fake, input);
  expect([status, output]).toEqual([1, ""]);
  expect(stdout).toContain(reason);
});

it("does nothing for the first commit, and goes back to an older run", () => {
  expect(choose({})).toMatchObject({ status: 0, output: "" });
  expect(choose({}, "12")).toMatchObject({ status: 0, output: "run=12" });
});
