import { expect, it } from "vitest";
import type { Grant } from "../core/execution-policy.js";
import { READY_LABEL, runGate } from "../core/gate.js";
import { createApi } from "../github/api.js";
import {
  type AdmissionGitHub,
  type Admitted,
  admitLocal,
  createAdmissionGitHub,
  recheck,
} from "./admission.js";

const [main, staging] = ["a".repeat(40), "b".repeat(40)];
const body = "## Acceptance criteria\n\n- AC1: It works.\n\n## Read first\n\n- a.ts";
const grants: Grant[] = [
  { repo: "o/r", modes: ["local"], max_usd: 5, since: "2026-12-28T10:00:00Z" },
];

function fake(change: Partial<AdmissionGitHub> = {}) {
  const read: string[] = [];
  const github: AdmissionGitHub = {
    me: async () => ({ id: 7, login: "ana" }),
    defaultBranch: async () => "main",
    issue: async () => ({ open: true, title: "Add a cart", body }),
    permissionOf: async () => "write",
    readFile: async (path) => {
      read.push(path);
      return undefined;
    },
    branchTip: async (branch) => (branch === "main" ? main : staging),
    openPullRequests: async () => [],
    openBlockers: async () => [],
    commentsBefore: async () => [],
    ...change,
  };
  return { github, read };
}
const admit = (change: Partial<AdmissionGitHub> = {}, more = {}) =>
  admitLocal({ github: fake(change).github, repo: "o/r", issue: 9, grants, ...more });
async function approved(): Promise<Admitted> {
  const result = await admit();
  if (!result.allowed) throw new Error(result.reason);
  return result.story;
}

it("AC1 of #223 gives the same work item as the gate of CI", async () => {
  const { github } = fake();
  const ci = await runGate({
    event: {
      ...{ action: "labeled", label: { name: READY_LABEL } },
      ...{ issue: { number: 9, title: "Add a cart", body }, sender: { id: 7, login: "ana" } },
    },
    ...{ baseSha: main, defaultBranch: "main", github },
  });
  const { workItem, baseBranch, repo } = await approved();
  expect(ci).toMatchObject({ allowed: true, workItem, baseBranch });
  expect([workItem.issue, workItem.baseSha, repo]).toEqual([9, main, "o/r"]);
  const again = await recheck(await approved(), { github, grants });
  expect(again).toEqual({ allowed: true, story: await approved() });
});

it("AC1 of #223 reads GitHub and never writes, so no label is added", async () => {
  const calls: string[] = [];
  const answers: [RegExp, unknown][] = [
    [/\/user$/, { id: 7, login: "ana" }],
    [/\/issues\/9$/, { state: "open", title: "Add a cart", body }],
    [/\/permission$/, { permission: "admin", user: { id: 7 } }],
    [/heads\/main$/, { ref: "refs/heads/main", object: { type: "commit", sha: main } }],
    [/\/pulls\?/, []],
    [/\/contents\/\?/, []],
    [/\/repos\/o\/r$/, { default_branch: "main" }],
  ];
  const send = (async (url: string, options: RequestInit = {}) => {
    calls.push(options.method ?? "GET");
    const answer = answers.find(([path]) => path.test(url))?.[1];
    return answer ? Response.json(answer) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  const api = createApi({ token: async () => "t", fetch: send });
  const github = createAdmissionGitHub({ api, repo: "o/r", token: "t", fetch: send });
  expect(await admitLocal({ github, repo: "o/r", issue: 9, grants })).toMatchObject({
    allowed: true,
  });
  expect(new Set(calls)).toEqual(new Set(["GET"]));
});

it.each<[string, Partial<AdmissionGitHub>, object, RegExp]>([
  [
    "edited text",
    { issue: async () => ({ open: true, title: "Add a cart", body: `${body}.` }) },
    {},
    /^The issue changed after you approved it, so nothing started/,
  ],
  [
    "a moved base",
    { branchTip: async () => staging },
    {},
    /^The branch `main` got new commits after you approved it/,
  ],
  ["no write access", { permissionOf: async () => "read" }, {}, /only people with write access/],
  ["an open blocker", { openBlockers: async () => ["#4"] }, {}, /this issue waits for #4/],
  [
    "a closed issue",
    { issue: async () => ({ open: false, title: "Add a cart", body }) },
    {},
    /^#9 is not an open issue/,
  ],
  ["a grant that is gone", {}, { grants: [] }, /You did not allow local runs for o\/r/],
  ["a computer without a worker", {}, { unavailable: "x is missing." }, /x is missing/],
])("AC2 of #223 stops before a worker for %s", async (_name, change, more, reason) => {
  const result = await recheck(await approved(), { github: fake(change).github, grants, ...more });
  expect(result).toEqual({ allowed: false, reason: expect.stringMatching(reason) });
  // The advice about the label is only for CI.
  expect(JSON.stringify(result)).not.toMatch(/Remove the label/);
});

it("AC2 of #223 does not take silence of GitHub for a yes", async () => {
  const fail = async () => {
    throw new Error("503");
  };
  for (const name of ["permissionOf", "openBlockers", "openPullRequests"] as const) {
    const result = await admit({ [name]: fail });
    expect(result).toEqual({ allowed: false, reason: expect.stringContaining("Run the command") });
  }
});

it("AC3 of #223 needs no workflow in the repo", async () => {
  const { github, read } = fake();
  const result = await admitLocal({ github, repo: "o/r", issue: 9, grants });
  expect(result.allowed).toBe(true);
  expect(new Set(read)).toEqual(new Set(["forge.yml"]));
});

it("AC1 AC4 of #411 gives the jobs the agent that works here, and changes nothing for the default", async () => {
  const from = async (file: string) => {
    const result = await admit({ readFile: async () => file });
    if (!result.allowed) throw new Error(result.reason);
    return result.story;
  };
  const other = await from(
    "agent: { runtime: copilot }\nother_agents: [{ runtime: codex }, { max_usd: 2 }]\nreview: { model: auto }\n",
  );
  const agent = { runtime: "claude-code", max_usd: 2 };
  expect(other).toMatchObject({ config: { agent, review: true }, workItem: { setup: { agent } } });
  const usual = await from("agent: { max_usd: 1 }\nother_agents: [{ runtime: codex }]\n");
  expect(usual.config.agent).toMatchObject({ runtime: "claude-code", max_usd: 1 });
  expect(usual.workItem).not.toHaveProperty("setup");
});
