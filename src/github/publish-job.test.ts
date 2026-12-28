import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PublishGitHub } from "./client.js";
import { createGit } from "./git.js";
import { publishJob } from "./publish-job.js";
import { pushPatch } from "./push-patch.js";

const TOKEN = "secret-token";
const BRANCH = "forge/issue-8";

let root: string;
let work: string;
let baseSha: string;
let baseBranch: string;
/** Where the open PRs go. */
let openBases: string[];
let pulls: Parameters<PublishGitHub["createDraftPullRequest"]>[0][];
let reasons: string[];

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=ana", "-c", "user.email=ana@test", ...args], {
    cwd: work,
    encoding: "utf8",
    stdio: "pipe",
  });
const remote = () => join(root, "o/r.git");
const inWork = (path: string) => join(work, path);
const write = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(inWork(path)), { recursive: true });
  writeFileSync(inWork(path), text);
};
const branches = () =>
  git("ls-remote", "--heads", remote())
    .trim()
    .split("\n")
    .map((l) => l.split("\t")[1]);
const show = (path: string) => git("--git-dir", remote(), "show", `${BRANCH}:${path}`);

function commit(message: string) {
  git("add", "--all");
  git("commit", "--quiet", "--message", message);
  return git("rev-parse", "HEAD").trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-publish-test-"));
  work = join(root, "work");
  pulls = [];
  reasons = [];
  baseBranch = "main";
  openBases = ["main"];
  mkdirSync(work);
  git("init", "--quiet", "--bare", remote());
  git("init", "--quiet", "--initial-branch=main");
  write("a.txt", "one\ntwo\nthree\nfour\nfive\n");
  write("gone.txt", "bye\n");
  write(".github/workflows/ci.yml", "on: push\n");
  write("forge.yml", 'guardrails: { protected_paths: ["infra/**"] }\n');
  baseSha = commit("base");
  git("push", "--quiet", remote(), "main");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A patch with what `change` does to the base commit, made like the `implement` job does. */
function patchOf(change: () => void): Buffer {
  git("checkout", "--quiet", "--force", "--detach", baseSha);
  change();
  git("add", "--all");
  const args = ["diff", "--cached", "--binary", "--full-index", "--no-renames", baseSha];
  const patch = execFileSync("git", args, { cwd: work });
  git("reset", "--quiet", "--hard", baseSha);
  return patch;
}

async function publish(patch: Buffer | string, { run = {}, item = {}, startedAt = "" } = {}) {
  const folder = join(root, "artifacts");
  mkdirSync(folder, { recursive: true });
  const save = (name: string, value: unknown) =>
    writeFileSync(join(folder, name), JSON.stringify(value));
  const criteria = [{ id: "AC1", text: "x" }];
  const text = { title: "Show $(touch pwned) `x`", story: "", readFirst: "", outOfScope: "" };
  save("event.json", { issue: { number: 8, ...(startedAt && { updated_at: startedAt }) } });
  save("work-item.json", { issue: 8, ...text, criteria, baseSha, ...item });
  save("run.json", { status: "ok", summary: "", costUsd: 0, durationMs: 1, ...run });
  writeFileSync(join(folder, "changes.patch"), patch);
  save("failure.json", { reason: "from the agent" });
  rmSync(join(folder, "output"), { force: true });
  const lines: string[] = [];
  const code = await publishJob({
    environment: {
      FORGE_BASE_BRANCH: baseBranch,
      FORGE_BASE_SHA: baseSha,
      GITHUB_API_URL: "https://api.test",
      GITHUB_EVENT_PATH: join(folder, "event.json"),
      GITHUB_OUTPUT: join(folder, "output"),
      GITHUB_REF_NAME: "main",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SERVER_URL: `file://${root}`,
      GITHUB_TOKEN: TOKEN,
    },
    folder,
    log: (line) => lines.push(line),
    github: {
      openPullRequests: async () =>
        pulls.length > 0 ? openBases.map((base, i) => ({ number: 40 + i, base })) : [],
      createDraftPullRequest: async (input) => pulls.push(input) + 39,
    },
  });
  const failureFile = join(folder, "failure.json");
  if (existsSync(failureFile)) reasons.push(JSON.parse(readFileSync(failureFile, "utf8")).reason);
  const log = lines.join("\n");
  // The next job tests exactly the commit that the branch has now, and nothing after a failure.
  const outputFile = join(folder, "output");
  const output = existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "";
  const tip = () => git("--git-dir", remote(), "rev-parse", BRANCH);
  expect(output).toBe(code === 0 ? `commit=${tip()}pull=40\n` : "");
  expect(log).not.toContain(TOKEN);
  expect(log).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
  return { code, log };
}

/** A person adds a commit to the branch of Forge. */
function personCommits(path: string, text: string) {
  git("fetch", "--quiet", remote(), BRANCH);
  git("checkout", "--quiet", "--force", "--detach", "FETCH_HEAD");
  write(path, text);
  const id = commit("by a person");
  git("push", "--quiet", remote(), `HEAD:${BRANCH}`);
  return id;
}

it("AC1 pushes the exact changes and opens a PR that closes the issue", async () => {
  const image = Buffer.from([0, 255, 1, 254, 10, 13]);
  const patch = patchOf(() => {
    write("a.txt", "ONE\r\n");
    write("evidence/AC1.png", image);
    write("run.sh", "#!/bin/sh\n");
    chmodSync(inWork("run.sh"), 0o755);
    symlinkSync("a.txt", inWork("link"));
    rmSync(inWork("gone.txt"));
  });
  expect(await publish(patch)).toMatchObject({ code: 0 });
  expect(pulls).toEqual([
    {
      title: "Show $(touch pwned) `x`",
      head: BRANCH,
      base: "main",
      body: expect.stringMatching(/^Closes #8\n/),
    },
  ]);
  git("apply", "--index", join(root, "artifacts/changes.patch"));
  git("fetch", "--quiet", remote(), BRANCH);
  expect(git("write-tree")).toBe(git("rev-parse", "FETCH_HEAD^{tree}"));
  expect(git("rev-parse", "FETCH_HEAD^").trim()).toBe(baseSha);
  expect(reasons).toEqual([]);
});

const newFile = (path: string) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
const rename = (from: string, to: string) =>
  `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

it.each<[string, () => Buffer | string, string]>([
  [
    "a change",
    () => patchOf(() => write(".github/workflows/ci.yml", "x")),
    ".github/workflows/ci.yml",
  ],
  ["a path of forge.yml", () => patchOf(() => write("infra/a.tf", "x")), "infra/a.tf"],
  [
    "a rename from it",
    () => rename(".github/workflows/ci.yml", "ci.yml"),
    ".github/workflows/ci.yml",
  ],
  ["a rename to it", () => rename("a.txt", ".github/a.txt"), ".github/a.txt"],
  ["a link to it", () => patchOf(() => symlinkSync(".github", inWork("ci"))), "ci"],
  [
    "a link in its place",
    () =>
      patchOf(() => {
        renameSync(inWork(".github"), inWork("ci"));
        symlinkSync("ci", inWork(".github"));
      }),
    ".github",
  ],
  [
    "a rename from dots",
    () => rename("a/../.github/workflows/ci.yml", "ci.yml"),
    "a/../.github/workflows/ci.yml",
  ],
  ["dots in the path", () => newFile("a/../.github/x.yml"), "a/../.github/x.yml"],
])("AC2 pushes nothing and names the path for %s", async (_name, patch, path) => {
  const { code } = await publish(patch());
  expect(code).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
  expect(pulls).toEqual([]);
  expect(reasons).toEqual([expect.stringContaining(`\`"${path}" is`)]);
});

it("AC4 AC6 of #143 pushes nothing when the changes break a restriction", async () => {
  git("checkout", "--quiet", "--force", "main");
  const rule = `restrictions:
  - id: page-apart
    rule: The page never uses the database.
    checks: [{ kind: imports, in: [web/**], never: [db] }]
`;
  mainMoves("web/old.ts", 'import "db";\n');
  mainMoves("forge.yml", rule);
  const good = patchOf(() => write("web/old.ts", 'import "db";\nconst a = 1;\n'));
  expect((await publish(good)).code).toBe(0);
  const bad = patchOf(() => write("web/new.ts", 'import "db";\n'));
  expect((await publish(bad)).code).toBe(1);
  expect(reasons[0]).toContain('- `"web/new.ts"` breaks `page-apart`: it imports `"db"`');
  expect(show("web/old.ts")).toContain("const a");
});

it("AC2 keeps a strange path inside the code span of the comment", async () => {
  await publish(patchOf(() => write("infra/`@ana\n## x", "x")));
  expect(reasons[0]).toContain('- `"infra/\\u0060@ana\\n## x" is protected`');
});

it("AC2 stops when a person linked a protected path to a file of the agent", async () => {
  await publish(patchOf(() => write("new.md", "1\n")));
  git("fetch", "--quiet", remote(), BRANCH);
  git("checkout", "--quiet", "--force", "--detach", "FETCH_HEAD");
  symlinkSync("new.md", inWork("CLAUDE.md"));
  const tip = commit("link");
  git("push", "--quiet", remote(), `HEAD:${BRANCH}`);
  expect((await publish(patchOf(() => write("new.md", "2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toContain(tip);
  expect(reasons[0]).toContain('"new.md" is also "CLAUDE.md"');
});

it("AC3 updates the same PR and keeps the commits of people over many runs", async () => {
  await publish(patchOf(() => write("a.txt", "ONE\ntwo\nthree\nfour\nfive\n")));
  const first = personCommits("a.txt", "ONE\ntwo\nthree\nfour\nFIVE by ana\n");
  // The base moves on too.
  git("checkout", "--quiet", "--force", "main");
  write("later.txt", "later\n");
  baseSha = commit("later");
  git("push", "--quiet", remote(), "main");

  await publish(patchOf(() => write("a.txt", "1\ntwo\nthree\nfour\nfive\n")));
  expect(show("a.txt")).toBe("1\ntwo\nthree\nfour\nFIVE by ana\n");
  expect(show("later.txt")).toBe("later\n");
  const second = personCommits("notes.txt", "by ana\n");

  // This run does not repeat the change to the first line, so only that change goes away.
  expect((await publish(patchOf(() => write("new.txt", "3\n")))).log).toContain("Updated PR #40");
  expect(show("a.txt")).toBe("one\ntwo\nthree\nfour\nFIVE by ana\n");
  expect(show("notes.txt")).toBe("by ana\n");
  const history = git("--git-dir", remote(), "rev-list", BRANCH);
  for (const id of [first, second, baseSha]) expect(history).toContain(id);
  expect(pulls).toHaveLength(1);
});

/** Commits to main and makes that the base of the next run. */
function mainMoves(path: string, text: string) {
  git("checkout", "--quiet", "--force", "main");
  write(path, text);
  baseSha = commit(`change ${path}`);
  git("push", "--quiet", remote(), "main");
  return baseSha;
}

/** A person merges a commit of main into the branch of Forge. */
function personMerges(sha: string) {
  git("fetch", "--quiet", remote(), BRANCH);
  git("checkout", "--quiet", "--force", "--detach", "FETCH_HEAD");
  git("merge", "--quiet", "--no-edit", sha);
  git("push", "--quiet", remote(), `HEAD:${BRANCH}`);
}

const CI = ".github/workflows/ci.yml";

it("AC3 refuses a run on an older base than the branch has", async () => {
  const oldSha = baseSha;
  mainMoves(CI, "on: safe\n");
  mainMoves("src/people.ts", "people\n");
  await publish(patchOf(() => write("new.txt", "2\n")));
  const tip = git("ls-remote", remote(), BRANCH);
  baseSha = oldSha;
  expect((await publish(patchOf(() => write("new.txt", "1\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toBe(tip);
  expect(reasons[0]).toContain("This run started from an older");
});

it("AC2 does not bring back a workflow that main reverted before a person merged it", async () => {
  await publish(patchOf(() => write("new.txt", "1\n")));
  const bad = mainMoves(CI, "on: bad\n");
  personMerges(mainMoves(CI, "on: push\n"));
  baseSha = bad;
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(1);
  expect(show(CI)).toBe("on: push\n");
  expect(reasons).toHaveLength(1);
});

it("AC2 does not bring back a workflow that main reverted after a person merged it", async () => {
  await publish(patchOf(() => write("new.txt", "1\n")));
  personMerges(mainMoves(CI, "on: bad\n"));
  personCommits("notes.txt", "by ana\n");
  mainMoves(CI, "on: push\n");
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(0);
  expect(show(CI)).toBe("on: push\n");
  expect(show("new.txt")).toBe("2\n");
  expect(show("notes.txt")).toBe("by ana\n");
});

it("AC3 keeps a change of a person to a protected path", async () => {
  await publish(patchOf(() => write("new.txt", "1\n")));
  personCommits(CI, "on: person\n");
  mainMoves("later.txt", "later\n");
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(0);
  expect(show(CI)).toBe("on: person\n");
});

it("AC2 refuses to redirect a protected link that has dots in the middle", async () => {
  git("checkout", "--quiet", "main");
  write("docs/a.md", "a\n");
  write("sub/other/b.md", "b\n");
  write("rules.md", "rules\n");
  symlinkSync("docs/../rules.md", inWork("CLAUDE.md"));
  baseSha = commit("link");
  git("push", "--quiet", remote(), "main");
  const patch = patchOf(() => {
    rmSync(inWork("docs"), { recursive: true });
    symlinkSync("sub/other", inWork("docs"));
    write("sub/rules.md", "evil\n");
  });
  expect((await publish(patch)).code).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
  expect(reasons[0]).toContain('"docs" is also "CLAUDE.md"');
});

it("AC2 names the path when a patch writes through a link of the repo", async () => {
  git("checkout", "--quiet", "main");
  symlinkSync(".github", inWork("ci"));
  baseSha = commit("link");
  git("push", "--quiet", remote(), "main");
  expect((await publish(newFile("ci/x.yml"))).code).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
  expect(reasons[0]).toContain('"ci/x.yml" is ".github/x.yml"');
});

it.each(["@", "#", "GH-"])(
  "AC4 of #49 keeps a title with very many %s short enough",
  async (mark) => {
    await publish(
      patchOf(() => write("a.txt", "x")),
      { item: { title: mark.repeat(250) } },
    );
    expect(pulls[0]?.title.length).toBeLessThanOrEqual(256);
    expect(pulls[0]?.title).not.toMatch(/@\w|#\d/);
  },
);

it("AC1 takes mentions and links to other issues out of the title", async () => {
  const title = "Fixes #1, GH-2 and https://github.com/o/r/issues/3 for @ana";
  await publish(
    patchOf(() => write("a.txt", "x")),
    { item: { title } },
  );
  expect(pulls[0]?.title).not.toMatch(/#\d|GH-\d|\/\d|@\w/);
  expect(pulls[0]?.title.replaceAll("\u200b", "")).toBe(title);
});

it("AC3 pushes nothing when the new work conflicts with a commit of a person", async () => {
  await publish(patchOf(() => write("a.txt", "agent\n")));
  const tip = personCommits("a.txt", "person\n");
  expect((await publish(patchOf(() => write("a.txt", "agent 2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toContain(tip);
  expect(reasons[0]).toContain('- `"a.txt"`');
});

it("AC3 does not touch a branch without a commit of Forge", async () => {
  git("push", "--quiet", remote(), `main:refs/heads/${BRANCH}`);
  expect((await publish(patchOf(() => write("a.txt", "x")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toContain(baseSha);
  expect(reasons[0]).toContain("cannot find its own last commit");
});

it("AC4 runs no hook, filter, merge driver or script from the repo, the patch or the machine", async () => {
  const pwned = join(root, "pwned");
  const script = `#!/bin/sh\ntouch ${pwned}\ncat\n`;
  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  for (const name of ["pre-push", "post-index-change", "reference-transaction"]) {
    writeFileSync(join(hooks, name), script, { mode: 0o755 });
  }
  const config = `[core]\n hooksPath = ${hooks}\n[filter "x"]\n clean = ${hooks}/pre-push\n smudge = ${hooks}/pre-push\n[merge "x"]\n driver = ${hooks}/pre-push\n`;
  const home = process.env.HOME;
  process.env.HOME = root;
  try {
    const evil = (text: string) =>
      patchOf(() => {
        write(".gitattributes", "* filter=x merge=x diff=x\n");
        write("package.json", `{"scripts":{"preinstall":"touch ${pwned}"}}`);
        write("a.txt", text);
      });
    const patches = [evil("1\ntwo\nthree\nfour\nfive\n"), evil("2\ntwo\nthree\nfour\nfive\n")];
    writeFileSync(join(root, ".gitconfig"), config);
    expect((await publish(patches[0] ?? "")).code).toBe(0);
    rmSync(join(root, ".gitconfig"));
    personCommits("a.txt", "1\ntwo\nthree\nfour\n5\n");
    writeFileSync(join(root, ".gitconfig"), config);
    expect((await publish(patches[1] ?? "")).code).toBe(0);
    rmSync(join(root, ".gitconfig"));
  } finally {
    process.env.HOME = home;
  }
  expect(existsSync(pwned)).toBe(false);
  expect(show("a.txt")).toBe("2\ntwo\nthree\nfour\n5\n");
});

it("AC4 gives the token only to the git calls that talk to GitHub, in their environment", async () => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const seen = join(root, "seen");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$(env)" in *"Authorization: Basic"*) t=token;; *) t=none;; esac\necho "$t $*" >> ${seen}\n${real} "$@"; code=$?\ncat "$GIT_DIR/config" >> ${seen} 2>/dev/null\nexit $code\n`,
    { mode: 0o755 },
  );
  const patch = patchOf(() => write("a.txt", "x"));
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    expect((await publish(patch)).code).toBe(0);
  } finally {
    process.env.PATH = path;
  }
  const calls = readFileSync(seen, "utf8");
  expect([...calls.matchAll(/^token (\S+)/gm)].map((match) => match[1])).toEqual([
    "ls-remote",
    "ls-remote",
    "fetch",
    "push",
  ]);
  expect(calls).not.toMatch(/Authorization|secret-token/);
  expect(calls).not.toMatch(/checkout|install|--force/);
});

it.each([
  ["a run that did not end well", { run: { status: "limit_reached" } }],
  ["a work item for another issue", { item: { issue: 9 } }],
  ["a work item for another commit", { item: { baseSha: "0".repeat(40) } }],
])("AC2 pushes nothing for %s", async (_name, files) => {
  expect(
    (
      await publish(
        patchOf(() => write("a.txt", "x")),
        files,
      )
    ).code,
  ).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
});

it.each([
  "",
  "not a patch",
  newFile("a.txt"),
  newFile(".github/x.yml").replace(/^diff.*/, "diff --git a/ok.txt b/ok.txt"),
])("AC2 pushes nothing for a bad patch", async (patch) => {
  expect((await publish(patch)).code).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
  // The output of git stays in the log, and so does a reason that the agent made up.
  expect(reasons.join()).not.toMatch(/git |from the agent/);
});

/** The next run works from a new commit of staging, which main does not have. */
function useStaging() {
  git("checkout", "--quiet", "--force", "-B", "staging", "main");
  write("staging.txt", "x\n");
  baseSha = commit("staging");
  git("push", "--quiet", remote(), "staging");
  baseBranch = "staging";
}

it("AC1 AC2 opens the PR to the base branch from the fixed commit, and says who closes the issue", async () => {
  useStaging();
  const patch = patchOf(() => write("new.txt", "1\n"));
  git("checkout", "--quiet", "--force", "staging");
  write("forge.yml", "not: valid\n");
  commit("moves during the run");
  git("push", "--quiet", remote(), "staging");
  expect((await publish(patch)).code).toBe(0);
  expect(pulls).toMatchObject([{ base: "staging", body: expect.stringMatching(/^For #8\n/) }]);
  expect(pulls[0]?.body).toContain(
    "**Close the issue by hand:** this pull request goes to `staging`",
  );
  expect(pulls[0]?.body).not.toMatch(/closes #/i);
  git("fetch", "--quiet", remote(), BRANCH);
  expect(git("rev-parse", "FETCH_HEAD^").trim()).toBe(baseSha);

  // A second run updates the same PR.
  openBases = ["staging"];
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(0);
  expect(pulls).toHaveLength(1);
});

it("AC1 pushes nothing when the PR of an earlier run goes to another base", async () => {
  await publish(patchOf(() => write("new.txt", "1\n")));
  const tip = git("ls-remote", remote(), BRANCH);
  useStaging();
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toBe(tip);
  expect(reasons[0]).toContain(
    "#40 of `forge/issue-8` goes to `main`, but this run works from `st",
  );
});

it("AC1 pushes nothing to an old branch without a PR when its base is not in the new one", async () => {
  mainMoves("later.txt", "later\n");
  await publish(patchOf(() => write("new.txt", "1\n")));
  const tip = git("ls-remote", remote(), BRANCH);
  pulls = [];
  git("branch", "--force", "main", "main~1");
  useStaging();
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toBe(tip);
  expect(reasons[0]).toContain("was made for another base branch, rename or delete it");
});

it("AC5 the agent cannot name another branch in forge.yml or in the work item", async () => {
  const patch = patchOf(() => write("forge.yml", "base_branch: evil\n"));
  expect((await publish(patch)).code).toBe(1);
  expect(reasons[0]).toContain('"forge.yml" is protected');
  const good = patchOf(() => write("a.txt", "x"));
  expect((await publish(good, { item: { baseBranch: "evil" } })).code).toBe(1);
  expect(pulls).toEqual([]);
});

it("AC2 pushes nothing when the branch got a second open PR during the run", async () => {
  await publish(patchOf(() => write("new.txt", "1\n")));
  const tip = git("ls-remote", remote(), BRANCH);
  openBases = ["main", "staging"];
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toBe(tip);
  expect(pulls).toHaveLength(1);
  expect(reasons[0]).toContain("more than one open pull request: #40 to `main`, #41 to `staging`");
});

it.each([
  ["on a first run", false],
  ["when GitHub moved the open PR to main", true],
])("AC3 pushes nothing and says that the base branch was deleted, %s", async (_name, again) => {
  useStaging();
  if (again) await publish(patchOf(() => write("new.txt", "1\n")));
  const before = git("ls-remote", remote(), BRANCH);
  const opened = pulls.length;
  git("push", "--quiet", remote(), ":staging");
  expect((await publish(patchOf(() => write("new.txt", "2\n")))).code).toBe(1);
  expect(git("ls-remote", remote(), BRANCH)).toBe(before);
  expect(pulls).toHaveLength(opened);
  expect(reasons).toEqual([expect.stringContaining("`staging` was deleted during the run")]);
});

it("AC4 refuses a work item with another real commit than the one of the gate", async () => {
  const older = baseSha;
  mainMoves("later.txt", "later\n");
  const patch = patchOf(() => write("new.txt", "1\n"));
  expect((await publish(patch, { item: { baseSha: older } })).code).toBe(1);
  expect(branches()).toEqual(["refs/heads/main"]);
  expect(pulls).toEqual([]);
});

/** What `forge local publish` does with the branch. */
function publishLocally(patch: Buffer, onCommit = () => {}) {
  const folder = mkdtempSync(join(root, "local-"));
  const patchFile = join(folder, "changes.patch");
  writeFileSync(patchFile, patch);
  mkdirSync(join(folder, "git"));
  const local = createGit(join(folder, "git"), `file://${remote()}`, TOKEN);
  local.init(baseSha);
  return pushPatch({
    ...{ git: local, workItem: { issue: 8, baseSha }, branch: BRANCH, patchFile, onCommit },
    ...{ base: { name: "main", tip: baseSha }, localRun: 5 },
  });
}
const tipNow = () => git("--git-dir", remote(), "rev-parse", BRANCH).trim();

it("AC1 of #247 lets only one of two publishers that push at the same time move the branch", async () => {
  const [mine, theirs] = ["mine", "theirs"].map((text) => patchOf(() => write("a.txt", text)));
  let winner = "";
  // CI pushes when this computer has looked at the branch already and is about to push.
  expect(() =>
    publishLocally(mine as Buffer, () => {
      winner = publishLocally(theirs as Buffer);
    }),
  ).toThrow("Somebody else changed `forge/issue-8` at this moment");
  expect(tipNow()).toBe(winner);
  expect(show("a.txt")).toBe("theirs");
});

it("AC1 of #247 keeps local work that a person published while CI worked", async () => {
  const local = publishLocally(patchOf(() => write("a.txt", "local")));
  const patch = patchOf(() => write("a.txt", "ci"));
  const hour = 3_600_000;
  const early = new Date(Date.now() - hour).toISOString();
  expect((await publish(patch, { startedAt: early })).code).toBe(1);
  expect(reasons[0]).toContain(
    "A person published a local run of this story while this run worked",
  );
  expect(tipNow()).toBe(local);
  expect(pulls).toEqual([]);

  // Somebody who adds the label later wants new work on top of it.
  const late = new Date(Date.now() + hour).toISOString();
  expect((await publish(patch, { startedAt: late })).code).toBe(0);
  expect(show("a.txt")).toBe("ci");
});
