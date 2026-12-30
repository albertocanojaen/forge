import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { READY_LABEL } from "../core/gate.js";
import { NEW_BRANCHES } from "../core/merges.js";
import { TRACKED_LABEL } from "../core/stories.js";
import { type Api, NoAccessError } from "./api.js";

const userSchema = z.object({ login: z.string(), id: z.int().positive() });
const orgsSchema = z.array(z.object({ login: z.string() }));
const repoSchema = z.object({ id: z.int().positive() });

export type Person = z.infer<typeof userSchema>;
export const readPerson = (api: Api): Promise<Person> => api.get("user", userSchema);

/** Where the login can have repos: its own account first. GitHub decides if it may create one. */
export async function readOwners(api: Api): Promise<string[]> {
  const [person, orgs] = await Promise.all([
    readPerson(api),
    api.get("user/orgs?per_page=100", orgsSchema),
  ]);
  return [person.login, ...orgs.map(({ login }) => login)];
}

/** GitHub never gives this number to another repo, also when the name is used again. */
export async function repoId(api: Api, repo: string): Promise<number | undefined> {
  try {
    return (await api.get(`repos/${repo}`, repoSchema)).id;
  } catch (error) {
    if (error instanceof NoAccessError && error.status === 404) return undefined;
    throw error;
  }
}

/** Creates an empty repo and gives its id. */
export async function createRepo(
  api: Api,
  { repo, hidden, person }: { repo: string; hidden: boolean; person: Person },
): Promise<number> {
  const [owner = "", name] = repo.split("/");
  const path = owner === person.login ? "user/repos" : `orgs/${owner}/repos`;
  try {
    return (await api.post(path, repoSchema, { name, private: hidden })).id;
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error;
    throw new ExplainedError(
      `Your login may not create a repo for ${owner}. Choose another owner, or run \`gh auth refresh -s repo,workflow\` in a terminal and try again.`,
    );
  }
}

const LABELS = [
  { name: READY_LABEL, color: "0E8A16", description: "Starts a Forge run on this issue" },
  { name: BLOCKED_LABEL, color: "E11D21", description: "Forge stopped; the comment says why" },
  {
    name: TRACKED_LABEL,
    color: "5319E7",
    description: "Built without Forge, but counted; starts no run",
  },
];

export async function createLabels(api: Api, repo: string): Promise<void> {
  const there = await api.get(
    `repos/${repo}/labels?per_page=100`,
    z.array(z.object({ name: z.string() })),
  );
  for (const label of LABELS) {
    if (there.some(({ name }) => name === label.name)) continue;
    await api.post(`repos/${repo}/labels`, z.unknown(), label);
  }
}

const refOf = (branch: string) => `refs/heads/${branch}`;
const BRANCH = refOf(NEW_BRANCHES.release);

const RESTRICTIONS_CHECK = "restrictions / Restrictions";

/** The rules of both branches. GitHub cannot look at the other branch, so `develop` allows both. */
const rulesOf = (branch: string, methods: string[], hasRestrictions: boolean) => ({
  name: `Forge: ${branch}`,
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: [refOf(branch)], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      type: "pull_request",
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: methods,
      },
    },
    ...(hasRestrictions
      ? [
          {
            type: "required_status_checks",
            parameters: {
              strict_required_status_checks_policy: false,
              required_status_checks: [{ context: RESTRICTIONS_CHECK }],
            },
          },
        ]
      : []),
  ],
});

/**
 * Makes `develop` the default branch and gives both branches their rules. Can be done again. Gives
 * `false` when GitHub keeps no rules for this repo.
 */
export async function protectBranches(
  api: Api,
  repo: string,
  hasRestrictions: boolean,
): Promise<boolean> {
  const { work, release } = NEW_BRANCHES;
  await api.patch(`repos/${repo}`, z.unknown(), {
    default_branch: work,
    allow_squash_merge: true,
    allow_merge_commit: true,
    allow_rebase_merge: false,
    squash_merge_commit_title: "PR_TITLE",
    squash_merge_commit_message: "PR_BODY",
    // It would also delete the branch of a release or of a sync.
    delete_branch_on_merge: false,
  });
  try {
    const there = await api.get(
      `repos/${repo}/rulesets?per_page=100`,
      z.array(z.object({ name: z.string() })),
    );
    for (const rules of [
      rulesOf(work, ["squash", "merge"], hasRestrictions),
      rulesOf(release, ["merge"], hasRestrictions),
    ]) {
      if (there.some(({ name }) => name === rules.name)) continue;
      await api.post(`repos/${repo}/rulesets`, z.unknown(), rules);
    }
    return true;
  } catch (error) {
    // A private repo of a free account has no rules.
    if (error instanceof NoAccessError) return false;
    throw error;
  }
}

/** Git without the config and hooks of this computer, so only what is written here happens. */
function git(folder: string, args: string[], extra: Record<string, string> = {}): Promise<string> {
  const env = {
    GIT_ALLOW_PROTOCOL: "https:file",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    HOME: folder,
    LC_ALL: "C",
    PATH: process.env.PATH,
    ...extra,
  };
  return new Promise((resolve, reject) => {
    const all = ["-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", ...args];
    execFile("git", all, { cwd: folder, env, timeout: 120_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      reject(new ExplainedError(`git ${args[0]} failed: ${stderr.trim().slice(-500)}`));
    });
  });
}

/** Puts all files in one commit on a new `main`, and gives its id. */
export async function firstCommit(folder: string, { login, id }: Person): Promise<string> {
  await git(folder, ["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(folder, ["add", "--all"]);
  // The address that GitHub gives to everybody, so the private one of the person stays private.
  const email = `${id}+${login}@users.noreply.github.com`;
  await git(folder, ["commit", "--quiet", "-m", "Start the project"], {
    GIT_AUTHOR_NAME: login,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: login,
    GIT_COMMITTER_EMAIL: email,
  });
  return git(folder, ["rev-parse", "HEAD"]);
}

/** Only for this address, and never as an argument, which other programs could read. */
const loginFor = (url: string, token: string) => ({
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: `http.${url}.extraHeader`,
  GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
});

/** Puts the files of one commit in an empty folder, without its history. Runs nothing of them. */
export async function fetchCommit(
  folder: string,
  { commit, url, token }: { commit: string; url: string; token: string },
): Promise<void> {
  // Some repos have the longer ids of SHA-256, and Git must know that from the start.
  const format = commit.length === 64 ? "sha256" : "sha1";
  await git(folder, ["init", "--quiet", "--template=", `--object-format=${format}`]);
  const login = loginFor(url, token);
  await git(folder, ["fetch", "--quiet", "--depth=1", "--no-tags", url, commit], login);
  await git(folder, ["checkout", "--quiet", "--detach", commit]);
  rmSync(join(folder, ".git"), { recursive: true });
}

/** Pushes the commit to an empty repo. Does nothing when it is there, and never forces. */
export async function firstPush(
  folder: string,
  {
    commit,
    url,
    token,
    branches = Object.values(NEW_BRANCHES),
  }: { commit: string; url: string; token: string; branches?: string[] },
): Promise<void> {
  const login = loginFor(url, token);
  const refs = await git(folder, ["ls-remote", url], login);
  if (refs.split("\n").some((line) => line === `${commit}\t${BRANCH}`)) return;
  if (refs) {
    throw new ExplainedError(
      `${url} has other commits already, so Forge changed nothing in it. Choose another name for the project.`,
    );
  }
  try {
    const both = branches.map((branch) => `${commit}:${refOf(branch)}`);
    await git(folder, ["push", "--quiet", "--no-verify", "--atomic", url, ...both], login);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ExplainedError(
      `The files could not be pushed. ${reason} If your login may not change workflows, run \`gh auth refresh -s repo,workflow\` in a terminal. Then try again.`,
    );
  }
}
