import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type AdmitGitHub, admitJob } from "./admit-job.js";

const [HEAD, MAIN, DEVELOP] = ["1", "2", "3"].map((one) => one.repeat(40)) as [
  string,
  string,
  string,
];
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-admit-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const pull = {
  ...{ open: true, base: "develop", body: "" },
  head: { branch: "forge/issue-9", sha: HEAD, repo: "o/r" },
};
type Change = {
  inputs?: object;
  environment?: object;
  pull?: object;
  github?: Partial<AdmitGitHub>;
};
async function admit(change: Change = {}) {
  const event = join(folder, "event.json");
  const output = join(folder, "output");
  writeFileSync(output, "");
  writeFileSync(
    event,
    JSON.stringify({
      inputs: { pull: "41", commit: HEAD, ...change.inputs },
      repository: { default_branch: "main" },
      sender: { id: 7, login: "ana" },
    }),
  );
  const lines: string[] = [];
  const code = await admitJob({
    environment: {
      ...{ GITHUB_API_URL: "https://api.test", GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output },
      ...{ GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "o/r", GITHUB_SHA: MAIN },
      ...{ GITHUB_TOKEN: "t", ...change.environment },
    },
    ...{ folder, log: (line) => lines.push(line) },
    github: {
      permissionOf: async () => "write",
      readFile: async () => "base_branch: develop\n",
      branchTip: async () => DEVELOP,
      pullRequest: async () => ({ ...pull, ...change.pull }),
      issue: async () => ({ title: "Cart", body: "## Acceptance criteria\n- AC1: It works." }),
      ...change.github,
    },
  });
  const file = join(folder, "work-item.json");
  const workItem = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  return { code, text: lines.join("\n"), output: readFileSync(output, "utf8"), workItem };
}

it("AC1 of #248 takes the story and the rules from the issue and the base branch", async () => {
  const { code, output, workItem } = await admit();
  expect(code).toBe(0);
  expect(output).toBe(`base_sha=${DEVELOP}\ncommit=${HEAD}\npull=41\n`);
  expect(workItem).toMatchObject({ issue: 9, baseSha: DEVELOP, criteria: [{ id: "AC1" }] });
});

const head = (change: object) => ({ pull: { head: { ...pull.head, ...change } } });
it.each<[string, Change, string]>([
  ["no number", { inputs: { pull: "41 --x" } }, "Give the number"],
  ["a short commit", { inputs: { commit: "1111111" } }, "the full id"],
  ["lines in an input", { inputs: { pull: "41\nbase_sha=x" } }, "Give the number"],
  ["another branch", { environment: { GITHUB_REF: "refs/heads/x" } }, 'branch "main"'],
  ["no write access", { github: { permissionOf: async () => "read" } }, "write access"],
  ["a closed one", { pull: { open: false } }, "not an open pull request"],
  ["a fork", head({ repo: "eve/r" }), "not an open pull request"],
  ["a deleted fork", head({ repo: null }), "not an open pull request"],
  ["another kind of branch", head({ branch: "feature" }), "not an open pull request"],
  ["an old commit", { inputs: { commit: MAIN } }, "another newest commit"],
  ["another base", { pull: { base: "main" } }, "another branch"],
  [
    "a story without criteria",
    { github: { issue: async () => ({ title: "x", body: null }) } },
    "AC1",
  ],
  [
    "no answer",
    { github: { permissionOf: () => Promise.reject(new Error("secret detail")) } },
    "did not give a clear answer",
  ],
])("AC1 of #248 refuses %s", async (_name, change, why) => {
  const { code, text, output, workItem } = await admit(change);
  expect(text).toContain(why);
  expect(text).not.toContain("secret detail");
  expect([code, output, workItem]).toEqual([1, "", undefined]);
});
