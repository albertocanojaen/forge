import { expect, it } from "vitest";
import { writeLocalNote } from "../core/local-note.js";
import { proofComment } from "../report/proof-comment.js";
import { createApi } from "./api.js";
import { blockerOf, branchesOf, mergePull, openRelease, readMerges, setDraft } from "./merges.js";

const node = (number: number, head: string, base: string, change: object = {}) => ({
  ...{ id: `P${number}`, number, title: `Pull ${number}`, isDraft: true, mergeable: "MERGEABLE" },
  url: `https://github.com/o/r/pull/${number}`,
  ...{ baseRefName: base, headRefName: head, headRefOid: `sha${number}`, isCrossRepository: false },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  ...change,
});
const rollup = (state?: string) => ({
  commits: { nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] },
});

function setUp(nodes: object[], files: object[] = [{}], runs?: object[], drafted?: object) {
  const writes: unknown[] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      const path = String(address).replace("https://api.github.com/", "");
      const { method = "GET", body } = init ?? {};
      const input = body ? JSON.parse(String(body)) : undefined;
      if (path === "graphql" && !input.query.startsWith("mutation")) {
        const repository = {
          defaultBranchRef: { name: "develop" },
          main: { name: "main" },
          config: null,
          verify: runs ? { __typename: "Blob" } : null,
          pullRequests: { nodes },
        };
        return Response.json({ data: { repository } });
      }
      if (method !== "GET") writes.push([method, path, input?.variables ?? input]);
      if (path.includes("/forge-verify.yml/runs?")) return Response.json({ workflow_runs: runs });
      if (path === "repos/o/r") return Response.json({ default_branch: "develop" });
      if (path.includes("/compare/")) return Response.json({ ahead_by: 3, files });
      if (drafted && path === "graphql") return Response.json(drafted);
      if (path.endsWith("/merge")) return Response.json({ merged: true });
      return Response.json({ number: 9, html_url: "https://github.com/o/r/pull/9" });
    },
  });
  return { api, writes };
}

it("AC5 of #144 merges with the right method, and cleans up only the branch of Forge", async () => {
  const pulls = [
    node(1, "forge/issue-1", "develop"),
    node(2, "develop", "main", { isDraft: false }),
    node(3, "main", "develop", { isDraft: false }),
  ];
  const { api, writes } = setUp(pulls);
  for (const number of [1, 2, 3]) await mergePull(api, "o/r", { number, sha: `sha${number}` });
  const merge = (n: number, method: string) => [
    "PUT",
    `repos/o/r/pulls/${n}/merge`,
    { merge_method: method, sha: `sha${n}` },
  ];
  expect(writes).toEqual([
    ["POST", "graphql", { id: "P1" }],
    merge(1, "squash"),
    ["DELETE", "repos/o/r/git/refs/heads/forge/issue-1", undefined],
    merge(2, "merge"),
    merge(3, "merge"),
  ]);
});

it.each([
  ["a failed check", rollup("FAILURE"), "A check failed"],
  ["a check that runs", rollup("PENDING"), "still run"],
  ["no check", rollup(), "No check has run"],
  ["conflicts", { mergeable: "CONFLICTING" }, "conflicts"],
  ["new commits", { headRefOid: "other" }, "new commits"],
  ["the wrong branch", { baseRefName: "main" }, "Send this to develop"],
])("AC5 of #144 merges nothing with %s", async (_, change, reason) => {
  const { api, writes } = setUp([node(1, "feature/x", "develop", change)]);
  await expect(mergePull(api, "o/r", { number: 1, sha: "sha1" })).rejects.toThrow(reason);
  expect(writes).toEqual([]);
});

it("merges without checks only when the person said yes to that", async () => {
  const { api, writes } = setUp([node(1, "feature/x", "develop", { isDraft: false, ...rollup() })]);
  await mergePull(api, "o/r", { number: 1, sha: "sha1", unchecked: true });
  expect(writes).toEqual([
    ["PUT", "repos/o/r/pulls/1/merge", { merge_method: "squash", sha: "sha1" }],
  ]);
  const failed = setUp([node(1, "feature/x", "develop", rollup("FAILURE"))]);
  await expect(
    mergePull(failed.api, "o/r", { number: 1, sha: "sha1", unchecked: true }),
  ).rejects.toThrow("A check failed");
  expect(failed.writes).toEqual([]);
});

const proofNode = (commit: string, author: object = { login: "github-actions" }) => ({
  author: { __typename: "Bot", ...author },
  body: proofComment({
    criteria: ["AC1", "AC2", "AC3"].map((id) => ({ id, text: `Given ${id}, then x.` })),
    results: {
      report: {
        ...{ passed: 1, failed: 1, skipped: 0 },
        tests: [
          { name: "AC1 x", status: "passed", criteria: ["AC1"] },
          { name: "AC2 x", status: "failed", criteria: ["AC2"] },
        ],
      },
    },
    screenshots: undefined,
    run: undefined,
    ...{ commit, runUrl: "https://github.com/o/r/actions/runs/7/attempts/1" },
    ...{ resultsUrl: undefined, screenshotsUrl: undefined },
  }),
});

it("AC1 of #426 merges open criteria only after a yes to exactly these", async () => {
  const comments = { nodes: [proofNode("sha1")] };
  const { api, writes } = setUp([
    node(1, "forge/issue-1", "develop", { isDraft: false, comments }),
  ]);
  const [pull] = (await readMerges(api, "o/r")).pulls;
  expect(pull?.open).toEqual([
    { id: "AC2", status: "failed" },
    { id: "AC3", status: "no_proof" },
  ]);
  expect(pull?.oldProof).toBeUndefined();
  const seen = { number: 1, sha: "sha1" };
  await expect(mergePull(api, "o/r", seen)).rejects.toThrow("No test proves AC2, AC3 of #1");
  // Such as a page from before the last run.
  await expect(mergePull(api, "o/r", { ...seen, open: ["AC2"] })).rejects.toThrow("proves AC3 of");
  expect(writes).toEqual([]);
  await mergePull(api, "o/r", { ...seen, open: ["AC2", "AC3"] });
  expect(writes).toHaveLength(2);
});

it("AC2 of #426 says that a proof is for an earlier commit, and believes only Forge", async () => {
  const of = async (one: object) => {
    const comments = { nodes: [one] };
    return (await readMerges(setUp([node(1, "x", "develop", { comments })]).api, "o/r")).pulls[0];
  };
  expect(await of(proofNode("sha0"))).toMatchObject({ oldProof: true });
  expect((await of(proofNode("sha0", { login: "eve" })))?.open).toBeUndefined();
});

it("AC1 AC2 AC3 of #429 changes the draft only when it is another one, and says when GitHub refuses", async () => {
  const said = (isDraft: boolean) => ({ data: { x: { pullRequest: { isDraft } } } });
  const ready = setUp([node(1, "x", "develop")], [], undefined, said(false));
  expect(await setDraft(ready.api, "o/r", { number: 1, draft: false })).toContain(
    "ready for review",
  );
  expect(ready.writes).toEqual([["POST", "graphql", { id: "P1" }]]);
  const same = setUp([node(1, "x", "develop")]);
  await setDraft(same.api, "o/r", { number: 1, draft: true });
  expect(same.writes).toEqual([]);
  const refused = { data: { x: null }, errors: [{ message: "no" }] };
  const { api } = setUp([node(1, "x", "develop")], [], undefined, refused);
  await expect(setDraft(api, "o/r", { number: 1, draft: false })).rejects.toThrow("still a draft");
  await expect(setDraft(api, "o/r", { number: 2, draft: false })).rejects.toThrow("not open");
});

it("opens a release only when production misses something", async () => {
  const { api, writes } = setUp([]);
  expect((await readMerges(api, "o/r")).waiting).toBe(3);
  await openRelease(api, "o/r");
  expect(writes).toEqual([
    ["POST", "repos/o/r/pulls", expect.objectContaining({ head: "develop", base: "main" })],
  ]);
  expect((await readMerges(setUp([], []).api, "o/r")).waiting).toBe(0);
  const open = setUp([node(2, "develop", "main")]);
  await expect(openRelease(open.api, "o/r")).rejects.toThrow("open already");
});

it("finds the branches of a repo that Forge did not create", () => {
  expect(branchesOf("main", "base_branch: staging", true)).toEqual({
    work: "staging",
    release: "main",
  });
  expect(branchesOf("main", undefined, true)).toEqual({ work: "main" });
  expect(branchesOf("develop", "not: valid", true)).toEqual({ work: "develop", release: "main" });
});

const note = writeLocalNote({
  ...{ version: 1, run: 5, commit: "a".repeat(40) },
  ...{ patch: "b".repeat(64), fingerprint: "c".repeat(64) },
  criteria: [{ id: "AC1", status: "proven" }],
});
const runOf = (change: object = {}) => ({
  ...{ id: 70, html_url: "https://github.com/o/r/actions/runs/70", head_branch: "develop" },
  ...{ display_title: "Forge verify #1 sha1", status: "completed", conclusion: "success" },
  ...change,
});
const local = node(1, "forge/issue-1", "develop", { body: `Made here.\n\n${note}` });

it.each<[string, object[], string | undefined]>([
  ["passed", [runOf()], undefined],
  ["is missing", [], "did not test"],
  ["still works", [runOf({ status: "in_progress", conclusion: null })], "still tests"],
  ["failed", [runOf({ conclusion: "failure" })], "did not confirm"],
  ["was cancelled", [runOf({ conclusion: "cancelled" })], "did not confirm"],
  ["is about an old commit", [runOf({ display_title: "Forge verify #1 sha0" })], "did not test"],
  ["is about another one", [runOf({ display_title: "Forge verify #11 sha1" })], "did not test"],
  ["is of another branch", [runOf({ head_branch: "mine" })], "did not test"],
  ["failed after a good one", [runOf({ conclusion: "failure" }), runOf()], "did not confirm"],
])(
  "AC2 of #249 offers the merge only after a good run in CI: the run %s",
  async (_name, runs, why) => {
    const { api, writes } = setUp([local], [], runs);
    const [pull] = (await readMerges(api, "o/r")).pulls;
    if (!pull) throw new Error("No pull request");
    const seen = { number: 1, sha: "sha1", unchecked: true };
    if (why) {
      expect(blockerOf(pull)).toContain(why);
      await expect(mergePull(api, "o/r", seen)).rejects.toThrow(why);
      expect(writes).toEqual([]);
    } else {
      expect(blockerOf(pull)).toBeUndefined();
      await mergePull(api, "o/r", seen);
      expect(writes.length).toBeGreaterThan(0);
    }
  },
);

it("AC2 of #249 changes nothing for work of CI, or without the workflow", async () => {
  const comment = { comments: { nodes: [{ body: note }] } };
  for (const [pull, runs, expected] of [
    [node(1, "forge/issue-1", "develop"), [], undefined],
    [local, undefined, undefined],
    [node(1, "forge/issue-1", "develop", comment), [], "missing"],
  ] as const) {
    const { api } = setUp([pull], [], runs && [...runs]);
    expect((await readMerges(api, "o/r")).pulls[0]?.verification).toBe(expected);
  }
});
