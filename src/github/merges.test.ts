import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { branchesOf, mergePull, openRelease, readMerges } from "./merges.js";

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

function setUp(nodes: object[], files: object[] = [{}]) {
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
          pullRequests: { nodes },
        };
        return Response.json({ data: { repository } });
      }
      if (method !== "GET") writes.push([method, path, input?.variables ?? input]);
      if (path.includes("/compare/")) return Response.json({ ahead_by: 3, files });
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
