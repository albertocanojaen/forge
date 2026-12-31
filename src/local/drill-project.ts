import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfig } from "../core/config.js";
import type { Grant } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { parseWorkItem } from "../core/work-item.js";
import type { Run } from "../daemon/run.js";
import { digestOf } from "../github/starter.js";
import { isFor, type Verification } from "../github/verifications.js";
import type { AdmissionGitHub, Admitted } from "./admission.js";
import { type Lease, openJournal } from "./journal.js";
import { preview } from "./preview.js";
import { proveCandidate } from "./proof.js";
import type { PublishApi, PullRequest } from "./publish.js";
import { workspaceOf } from "./workspace.js";

const REPO = "forge/drill";
const TITLE = "Say hello";
const BODY = "## Acceptance criteria\n\n- AC1: The program says hello.";
const CONFIG =
  "agent: { max_usd: 1 }\napp: { install: 'true', test: node test.cjs, junit: junit.xml }\n";
const testsWith = (name: string) =>
  `require("node:fs").writeFileSync("junit.xml", '<testsuite><testcase name="${name}"/></testsuite>');\n`;
/** It does what an agent does, and asks no model. */
const AGENT = `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
writeFileSync("hello.txt", "hello\\n");
writeFileSync("test.cjs", ${JSON.stringify(testsWith("AC1 says hello"))});
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0, result: "Done." }));
`;

export type DrillProject = ReturnType<typeof createDrillProject>;
export type DrillInput = { run: Run; environment: NodeJS.ProcessEnv; data: string; root: string };

/**
 * A small project in a folder of its own, with a scripted agent and a GitHub in memory. The worker,
 * the journal, the tests and Git are the real ones.
 */
export function createDrillProject({ run, environment, data: real, root }: DrillInput) {
  const [repo, data, remote, program] = ["repo", "data", "remote.git", "agent.cjs"].map((name) =>
    join(root, name),
  ) as [string, string, string, string];
  for (const folder of [repo, data]) mkdirSync(folder);
  for (const name of ["images", "programs"]) {
    if (existsSync(join(real, name))) symlinkSync(join(real, name), join(data, name));
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Forge", "-c", "user.email=forge@localhost", ...args], {
      ...{ cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  const files = {
    "forge.yml": CONFIG,
    "package.json": "{}",
    "package-lock.json": "{}",
    "test.cjs": testsWith("starts"),
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  writeFileSync(program, AGENT, { mode: 0o755 });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "--message", "Start");
  git("clone", "--quiet", "--bare", repo, remote);
  const baseSha = git("rev-parse", "HEAD");

  const tipOf = (branch: string) => {
    try {
      return git("--git-dir", remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    } catch {
      return undefined;
    }
  };
  const github: AdmissionGitHub = {
    me: async () => ({ id: 1, login: "you" }),
    defaultBranch: async () => "main",
    issue: async () => ({ open: true, title: TITLE, body: BODY }),
    permissionOf: async () => "write",
    readFile: async (path, sha) => git("show", `${sha}:${path}`),
    branchTip: async (branch) => tipOf(branch),
    openPullRequests: async () => [],
    openBlockers: async () => [],
    commentsBefore: async () => [],
  };
  const grants: Grant[] = [
    { repo: REPO, modes: ["local"], max_usd: 1, since: new Date().toISOString() },
  ];
  const storyOf = (issue: number): Admitted => ({
    ...{ repo: REPO, baseBranch: "main", config: parseConfig(CONFIG) },
    workItem: parseWorkItem({ issue, title: TITLE, body: BODY, baseSha }),
    textDigest: digestOf(TITLE, BODY),
  });
  const claimWith = (journal: ReturnType<typeof openJournal>, issue: number): Lease => {
    const { workItem, textDigest } = storyOf(issue);
    const claimed = journal.claim({
      ...{ repository: REPO, runtime: "claude-code", workItem, limit: 1 },
      request: { clone: repo, baseBranch: "main", textDigest, head: null, by: "service" },
    });
    if (claimed.acquired) return claimed.lease;
    throw new ExplainedError("The story of the drill is taken.");
  };
  return {
    ...{ root, data, github, grants, claimWith, agent: { program } },
    /** The story up to its proof, as `forge local preview` and `verify` do it. */
    async build(issue: number) {
      const lease = claimWith(openJournal({ data }), issue);
      const done = await preview({
        ...{ run, environment, data, source: repo, story: storyOf(issue), lease },
        ...{ modelKey: "no-key", agent: { program } },
      });
      if (!done.ok) throw new ExplainedError(`The scripted agent made no patch. ${done.reason}`);
      const workspace = workspaceOf(data, lease.get());
      const input = { run, environment, data, workspace, lease, log: () => {} };
      const { proof } = await proveCandidate(input);
      return { lease, workspace, proof, loaded: done.result };
    },
    /** What GitHub has after the drill, and an answer that gets lost once. */
    remote: () => createRemote({ url: `file://${remote}`, tipOf }),
    commits: (branch: string) =>
      Number(git("--git-dir", remote, "rev-list", "--count", `main..${branch}`)),
  };
}

function createRemote({
  url,
  tipOf,
}: {
  url: string;
  tipOf: (branch: string) => string | undefined;
}) {
  const pulls: PullRequest[] = [];
  const comments: string[] = [];
  const verifications: Verification[] = [];
  let isLost = false;
  const api: PublishApi = {
    pullRequests: async () => pulls,
    async createPullRequest({ head, base, body }) {
      pulls.unshift({ number: pulls.length + 1, base, body, open: true, head: tipOf(head) ?? "" });
      if (!isLost) {
        isLost = true;
        throw new ExplainedError("The answer of GitHub got lost.");
      }
      return pulls.length;
    },
    comments: async () => comments,
    comment: async (_pull, body) => void comments.push(body),
    isRunning: async () => false,
    canVerify: async () => true,
    async startVerification(pull, commit) {
      const run = verifications.length + 1;
      const address = `https://github.com/${REPO}/actions/runs/${run}`;
      const title = `Forge verify #${pull} ${commit}`;
      verifications.unshift({ run, url: address, title, state: "passed" });
    },
    verifications: async (pull, commit) => verifications.filter((one) => isFor(one, pull, commit)),
  };
  return { api, url, token: "no-token", pulls, verifications };
}
