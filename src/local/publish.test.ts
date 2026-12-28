import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { readLocalNote } from "../core/local-note.js";
import { NoDraftsError } from "../github/api.js";
import { isFor, type Verification } from "../github/verifications.js";
import { openJournal } from "./journal.js";
import { createProject } from "./local.fake.js";
import type { PublishApi, PullRequest } from "./publish.js";

const BRANCH = "forge/issue-9";
const files = {
  "forge.yml": JSON.stringify({ app: { install: "npm ci", test: "npm test" } }),
  "a.txt": "one\ntwo\nthree\n",
};

let project: ReturnType<typeof createProject>;
let remote: string;
let pulls: (PullRequest & { title: string; draft: boolean })[];
let comments: string[];
let drafts: boolean;
let running: boolean;
let hybrid: boolean;
/** The runs that verify, the newest first, with the commit of each one. */
let verifications: (Verification & { commit: string })[];
/** Something that happens on GitHub right before a call. */
let before: Partial<Record<keyof PublishApi, () => void>>;
/** The answer of this call gets lost, and what it did stays. */
let lost: keyof PublishApi | undefined;

const git = (...args: string[]) =>
  execFileSync("git", ["--git-dir", remote, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const tip = () => {
  try {
    return git("rev-parse", "--verify", "--quiet", BRANCH);
  } catch {
    return null;
  }
};

beforeEach(async () => {
  project = createProject(files);
  remote = join(project.root, "remote.git");
  project.git("clone", "--quiet", "--bare", project.repo, remote);
  [pulls, comments, drafts, running, before, lost] = [[], [], true, false, {}, undefined];
  [hybrid, verifications] = [false, []];
  expect((await project.forge(["allow", "o/r"])).code).toBe(0);
});
afterEach(() => project.remove());

const api: PublishApi = {
  pullRequests: async () => pulls,
  async createPullRequest({ title, base, body, draft }) {
    if (draft && !drafts) throw new NoDraftsError();
    const number = 40 + pulls.length;
    pulls.unshift({ ...{ number, title, base, body, draft, open: true }, head: tip() ?? "" });
    return number;
  },
  comments: async () => comments,
  comment: async (_pull, body) => void comments.push(body),
  isRunning: async () => running,
  canVerify: async () => hybrid,
  startVerification: async (pull, commit) => {
    const run = 70 + verifications.length;
    const url = `https://github.com/o/r/actions/runs/${run}`;
    const title = `Forge verify #${pull} ${commit}`;
    verifications.unshift({ run, url, title, state: "running", commit });
  },
  verifications: async (pull, commit) => verifications.filter((one) => isFor(one, pull, commit)),
};
const watched = new Proxy(api, {
  get: (target, name: keyof PublishApi) =>
    String(name) === "then"
      ? undefined
      : async (...args: never[]) => {
          before[name]?.();
          const answer = await (target[name] as (...all: never[]) => Promise<unknown>)(...args);
          if (lost !== name) return answer;
          lost = undefined;
          throw new ExplainedError("The answer got lost.");
        },
});

const publish = (run: number, change: Parameters<typeof project.forge>[2] = {}) =>
  project.forge(["publish", String(run)], "", {
    publisher: async () => ({ api: watched, url: `file://${remote}`, token: "secret-token" }),
    wait: async () => {},
    ...change,
  });
const entryOf = (run: number) => openJournal({ data: project.data, now: Date.now }).read(run);

/** Somebody pushes a commit to the work branch. */
function push(message = "by a person", from = tip() ?? project.baseSha, file = "human.txt") {
  const { repo } = project;
  project.git("fetch", "--quiet", remote, from);
  project.git("checkout", "--quiet", "--detach", from);
  appendFileSync(join(repo, file), "x\n");
  project.git("add", "--all");
  project.git("commit", "--quiet", "--message", message);
  project.git("push", "--quiet", remote, `HEAD:refs/heads/${BRANCH}`);
  project.git("checkout", "--quiet", "main");
  return tip();
}

it("AC1 of #246 opens a draft for exactly the approved patch, and runs nothing of the project", async () => {
  const trap = join(project.root, "ran");
  const hook = `#!/bin/sh\ntouch ${trap}\n`;
  // A hook of the clone, and one that the patch brings.
  writeFileSync(join(project.repo, ".git/hooks/pre-push"), hook, { mode: 0o755 });
  const one = project.verified({ "a.txt": "ONE\n", "postinstall.sh": hook });
  const { code, text, asked } = await publish(one.execution.run);
  expect(text).toContain("Pull request #40 is there.");
  expect(code).toBe(0);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain(one.loaded.candidate.patch.sha256.slice(0, 12));

  expect(pulls).toMatchObject([{ draft: true, base: "main", title: "Add a cart" }]);
  expect(pulls[0]?.body).toMatch(/^Closes #9\n/);
  expect(git("show", `${BRANCH}:a.txt`)).toBe("ONE");
  expect(git("rev-parse", `${BRANCH}^`)).toBe(project.baseSha);
  expect(git("diff", "--name-only", project.baseSha, BRANCH).split("\n")).toEqual(
    one.loaded.candidate.paths,
  );
  expect(() => execFileSync("ls", [trap], { stdio: "pipe" })).toThrow();
  const entry = entryOf(one.execution.run);
  expect(entry && stateOf(entry.execution)).toBe("published");
  expect(entry?.publication).toEqual({ commit: tip(), pull: 40 });
});

it("AC1 of #246 publishes nothing without a yes, or for a run whose tests did not run", async () => {
  const one = project.verified({ "b.txt": "b" });
  const { run } = one.execution;
  for (const ask of [async () => false, undefined]) {
    const { code, text } = await publish(run, { ask });
    expect(code).toBe(1);
    expect(text).toContain("Nothing is published");
  }
  project.remove();
  project = createProject(files);
  const other = project.previewed({ "b.txt": "b" });
  other.lease.release();
  expect((await publish(other.execution.run)).text).toContain('is "candidate"');
  expect(pulls).toEqual([]);
});

type Verified = ReturnType<ReturnType<typeof createProject>["verified"]>;
it.each<[string, (one: Verified) => Parameters<typeof publish>[1] | undefined, string]>([
  [
    "issue",
    () => ({ github: async () => project.gitHub("- AC1: Something else.").github }),
    "The issue changed",
  ],
  [
    "base branch",
    () => ({
      github: async () => ({ ...project.gitHub().answers, branchTip: async () => push() }),
    }),
    "got new commits",
  ],
  [
    "permission",
    () => ({
      github: async () => ({ ...project.gitHub().answers, permissionOf: async () => "read" }),
    }),
    "write access",
  ],
  [
    "patch, after the question",
    (one) => ({
      ask: async () => {
        appendFileSync(one.loaded.patchFile, "\n");
        return true;
      },
    }),
    "changed after the checks",
  ],
  [
    "head of the branch",
    () => {
      push();
      return {};
    },
    "commits that this run does not know",
  ],
  [
    "consent of this computer",
    () => ({
      ask: async () => {
        await project.forge(["forbid", "o/r"]);
        return true;
      },
    }),
    "forge local allow",
  ],
])("AC2 of #246 writes nothing after a change of the %s", async (_name, change, why) => {
  const one = project.verified({ "a.txt": "ONE\n" });
  const more = change(one);
  const head = tip();
  let old = head;
  const { code, text } = await publish(one.execution.run, more);
  // One of the cases moves the branch itself, while Forge reads.
  if (_name === "base branch") old = tip();
  expect(text).toContain(why);
  expect(code).toBe(1);
  expect(tip()).toBe(old);
  expect(pulls).toEqual([]);
  const entry = entryOf(one.execution.run);
  expect(entry && stateOf(entry.execution)).toBe("verified");
});

it("AC2 of #246 checks the protected paths of the base commit again", async () => {
  project.remove();
  project = createProject({
    ...files,
    "forge.yml": JSON.stringify({
      ...{ app: { install: "npm ci", test: "npm test" } },
      guardrails: { protected_paths: ["infra/**"] },
    }),
  });
  expect(() => project.verified({ "infra/a.tf": "x" })).toThrow("infra/a.tf");
});

it("AC3 of #246 asks before a normal pull request", async () => {
  drafts = false;
  const one = project.verified({ "a.txt": "ONE\n" });
  const answers = [true, false];
  const no = await publish(one.execution.run, { ask: async () => answers.shift() ?? false });
  expect(no.code).toBe(1);
  expect(no.text).toContain("you said no to a normal one");
  expect(pulls).toEqual([]);

  const yes = await publish(one.execution.run);
  expect(yes.code).toBe(0);
  expect(yes.asked[1]).toContain("no draft pull requests");
  expect(pulls).toMatchObject([{ draft: false }]);
  expect(pulls[0]?.body).toMatch(/^\*\*Review this before you merge it\.\*\*/);
});

it("AC4 of #246 says which commit the local evidence is about, and that it is not from CI", async () => {
  const one = project.verified({ "a.txt": "ONE\n" });
  await publish(one.execution.run);
  const body = pulls[0]?.body ?? "";
  expect(body).toContain("**Local evidence, not from CI.**");
  expect(body).toContain(`- Commit: ${tip()}`);
  expect(body).toContain("1 proven, 0 failed, 0 without proof");
  expect(readLocalNote(body)).toMatchObject({
    ...{ commit: tip(), run: one.execution.run, patch: one.loaded.candidate.patch.sha256 },
    criteria: [{ id: "AC1", status: "proven" }],
  });
  // This repo has no workflow for it, so none started.
  expect(verifications).toEqual([]);
});

it("AC1 of #247 waits for a run in CI", async () => {
  running = true;
  const one = project.verified({ "a.txt": "ONE\n" });
  expect((await publish(one.execution.run)).text).toContain("in CI works on this story now");
  expect(tip()).toBeNull();
});

it("AC2 of #247 finds a pull request whose answer got lost, and opens no other one", async () => {
  lost = "createPullRequest";
  const one = project.verified({ "a.txt": "ONE\n" });
  expect((await publish(one.execution.run)).code).toBe(1);
  const pushed = tip();
  expect(pulls).toHaveLength(1);
  const again = await publish(one.execution.run);
  expect(again.text).toContain("Pull request #40 is there.");
  expect(again.code).toBe(0);
  expect([pulls.length, comments.length, tip()]).toEqual([1, 0, pushed]);
});

it("AC2 of #247 goes on after a push whose answer got lost, without a second push", async () => {
  before.createPullRequest = () => {
    before = {};
    throw new ExplainedError("The computer went off.");
  };
  const one = project.verified({ "a.txt": "ONE\n" });
  expect((await publish(one.execution.run)).code).toBe(1);
  const pushed = tip();
  expect(pushed).not.toBeNull();
  expect(entryOf(one.execution.run)?.publication).toEqual({ commit: pushed });
  expect((await publish(one.execution.run)).code).toBe(0);
  expect(tip()).toBe(pushed);
  expect(git("rev-list", "--count", `${project.baseSha}..${BRANCH}`)).toBe("1");
});

it("AC2 of #247 does not open a pull request again that a person closed", async () => {
  lost = "createPullRequest";
  const one = project.verified({ "a.txt": "ONE\n" });
  await publish(one.execution.run);
  if (pulls[0]) pulls[0].open = false;
  const again = await publish(one.execution.run);
  expect(again.code).toBe(1);
  expect(again.text).toContain("is closed or merged");
  expect(pulls).toHaveLength(1);
});

it("AC3 of #247 keeps commits of a person that came after a lost answer", async () => {
  lost = "createPullRequest";
  const one = project.verified({ "a.txt": "ONE\n" });
  await publish(one.execution.run);
  const theirs = push();
  const again = await publish(one.execution.run);
  expect(again.code).toBe(1);
  expect(again.text).toContain("commits that this run does not know");
  expect(tip()).toBe(theirs);
});

it("adds a commit and one comment to the open pull request of earlier work", async () => {
  const first = project.verified({ "a.txt": "ONE\n" });
  await publish(first.execution.run);
  const head = tip();
  const second = project.verified({ "b.txt": "b\n" }, head);
  expect((await publish(second.execution.run)).text).toContain("Pull request #40 is there.");
  expect(git("rev-parse", `${BRANCH}^`)).toBe(head);
  expect(git("show", `${BRANCH}:a.txt`)).toBe("one\ntwo\nthree");
  expect(pulls).toHaveLength(1);
  expect(comments.map((text) => readLocalNote(text)?.commit)).toEqual([tip()]);
});

it("AC1 of #249 asks CI to test exactly the published commit, and writes down its run", async () => {
  hybrid = true;
  const one = project.verified({ "a.txt": "ONE\n" });
  const { code, text } = await publish(one.execution.run);
  expect(code).toBe(0);
  expect(text).toContain("CI tests this commit: https://github.com/o/r/actions/runs/70");
  expect(verifications.map(({ commit }) => commit)).toEqual([tip()]);
  expect(entryOf(one.execution.run)?.publication).toEqual({
    ...{ commit: tip(), pull: 40 },
    verification: { run: 70, url: "https://github.com/o/r/actions/runs/70" },
  });
  // The same command again starts nothing while that run works, or after it went well.
  await publish(one.execution.run);
  if (verifications[0]) verifications[0].state = "passed";
  await publish(one.execution.run);
  expect([verifications.length, pulls.length]).toEqual([1, 1]);
  // After a bad end it can be worth another try.
  if (verifications[0]) verifications[0].state = "failed";
  await publish(one.execution.run);
  expect(entryOf(one.execution.run)?.publication?.verification?.run).toBe(71);
});

it("AC1 of #249 finds the run of a request whose answer got lost, and keeps the pull request", async () => {
  [hybrid, lost] = [true, "startVerification"];
  const one = project.verified({ "a.txt": "ONE\n" });
  const first = await publish(one.execution.run);
  expect(first.code).toBe(1);
  expect(first.text).toContain("The pull request is there, but CI may not test it.");
  expect(first.text).toContain(`forge local publish ${one.execution.run}`);
  expect((await publish(one.execution.run)).code).toBe(0);
  expect(verifications).toHaveLength(1);
});

it("AC1 of #249 asks nothing for a pull request that has newer commits", async () => {
  const one = project.verified({ "a.txt": "ONE\n" });
  await publish(one.execution.run);
  hybrid = true;
  if (pulls[0]) pulls[0].head = push() ?? "";
  const again = await publish(one.execution.run);
  expect(again.text).toContain("has newer commits");
  expect(verifications).toEqual([]);
});
