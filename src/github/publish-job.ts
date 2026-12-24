import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { agentRunSchema } from "../core/agent-run.js";
import { parseConfig } from "../core/config.js";
import { ExplainedError, FAILURE_FILE } from "../core/failure.js";
import { openPullsProblem, workBranch } from "../core/open-pulls.js";
import { findBadNames, findProblems, type Problem, quote } from "../core/protected-paths.js";
import { brokenText, findBroken } from "../core/restrictions.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import { createGitHubClient, type PublishGitHub, tokenSchema } from "./client.js";
import { createGit } from "./git.js";

const envSchema = z.object({
  /** Where the run works from, as `gate` found it. The PR goes to this branch. */
  FORGE_BASE_BRANCH: z.string().min(1),
  FORGE_BASE_SHA: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  GITHUB_API_URL: z.url(),
  GITHUB_EVENT_PATH: z.string().min(1),
  /** For an `issues` event this is the default branch. */
  GITHUB_REF_NAME: z.string().min(1),
  /** Where a step leaves its outputs. */
  GITHUB_OUTPUT: z.string().min(1),
  GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  GITHUB_SERVER_URL: z.url(),
  GITHUB_TOKEN: tokenSchema,
});
const eventSchema = z.object({ issue: z.object({ number: z.int().positive() }) });

export type PublishOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where `work-item.json`, `run.json` and `changes.patch` are. */
  folder: string;
  log: (line: string) => void;
  github?: PublishGitHub;
};

/** The `publish` job: pushes the patch to `forge/issue-N` and opens a draft PR. */
export async function publishJob(options: PublishOptions): Promise<number> {
  const { environment, folder, log } = options;
  const failureFile = join(folder, FAILURE_FILE);
  // The files of the agent are in this folder too, and only Forge may write this one.
  rmSync(failureFile, { force: true });
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  const env = parsed.data;

  let workItem: WorkItem;
  try {
    const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
    const event = eventSchema.parse(read(env.GITHUB_EVENT_PATH));
    workItem = workItemSchema.parse(read(join(folder, "work-item.json")));
    const { status } = agentRunSchema.parse(read(join(folder, "run.json")));
    // The event and the commit do not come from files, so those cannot choose another issue or config.
    if (workItem.issue !== event.issue.number || workItem.baseSha !== env.FORGE_BASE_SHA) {
      throw new Error("work-item.json is from another run");
    }
    if (status !== "ok") throw new Error("the agent run did not end well");
  } catch {
    log(
      "Error: work-item.json, run.json or the event is missing, not valid or not from a good run. Run `forge gate` and `forge implement` first.",
    );
    return 1;
  }

  const { issue, title } = workItem;
  const branch = workBranch(issue);
  const github =
    options.github ??
    createGitHubClient({
      apiUrl: env.GITHUB_API_URL,
      repo: env.GITHUB_REPOSITORY,
      token: env.GITHUB_TOKEN,
    });
  const gitDir = mkdtempSync(join(tmpdir(), "forge-publish-"));
  try {
    const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}.git`;
    const git = createGit(gitDir, url, env.GITHUB_TOKEN);
    const patchFile = join(folder, "changes.patch");
    const base = env.FORGE_BASE_BRANCH;
    git.init(workItem.baseSha);
    // First, because GitHub closes or moves the PRs to a branch that is deleted.
    const baseTip = git.remoteTip(base);
    if (!baseTip) {
      throw new ExplainedError(
        `The branch \`${base}\` was deleted during the run, so there is nowhere to send the pull request. Nothing was pushed. Restore the branch, or correct \`base_branch\` in \`forge.yml\`, and run again.`,
      );
    }
    const pulls = await github.openPullRequests(branch);
    const problem = openPullsProblem(pulls, branch, base);
    if (problem) throw new ExplainedError(problem);
    const [open] = pulls;
    const commit = pushPatch(git, workItem, branch, { name: base, tip: baseTip }, patchFile);
    const number =
      open?.number ??
      (await github.createDraftPullRequest({
        title: plainTitle(title),
        head: branch,
        base,
        body: pullBody(issue, base, env.GITHUB_REF_NAME),
      }));
    // `verify` tests this commit, also when somebody pushes to the branch in the meantime, and
    // `report` comments on this pull request.
    appendFileSync(env.GITHUB_OUTPUT, `commit=${commit}\npull=${number}\n`);
    log(`${open ? "Updated" : "Opened draft"} PR #${number} from ${branch}.`);
    return 0;
  } catch (error) {
    log(`Error: ${messageOf(error)}`);
    // Other errors can hold paths and output of programs, so they stay in the log.
    if (error instanceof ExplainedError) {
      writeFileSync(failureFile, JSON.stringify({ reason: error.message }));
    }
    return 1;
  } finally {
    rmSync(gitDir, { recursive: true, force: true });
  }
}

/** Gives the commit that the branch has now. */
function pushPatch(
  git: ReturnType<typeof createGit>,
  { issue, baseSha }: WorkItem,
  branch: string,
  base: { name: string; tip: string },
  patchFile: string,
): string {
  const tip = git.remoteTip(branch);
  git.fetch(tip ? [baseSha, tip, base.tip] : [baseSha], { history: tip !== undefined });
  const { guardrails, restrictions } = parseConfig(git.readFile(baseSha, "forge.yml"));
  const patterns = guardrails.protected_paths;
  const refuseBroken = (tree: string, changed: { path: string }[]) => {
    if (restrictions.length === 0) return;
    const broken = findBroken(
      restrictions,
      changed.map(({ path }) => ({
        path,
        before: git.text(baseSha, path),
        after: git.text(tree, path),
      })),
    );
    if (broken.length === 0) return;
    throw new ExplainedError(
      `The changes break a restriction of this project, so nothing was pushed. Change the issue so that it can be done without that, and run again. If the restriction is wrong, change it in \`forge.yml\` first.\n\n${brokenText(broken)}`,
    );
  };

  // Git gives no clear reason when it refuses a path, so look at the names first.
  const before = git.files(baseSha);
  refuseProblems(findBadNames(git.patchPaths(patchFile), before.links, patterns));
  const tree = git.applyPatch(baseSha, patchFile);
  const changes = git.changes(baseSha, tree);
  if (changes.length === 0) throw new ExplainedError("The patch changes nothing. Run Forge again.");
  const check = ({ links, paths }: ReturnType<typeof git.files>, all = changes) =>
    refuseProblems(findProblems({ changes: all, links, files: paths, patterns }));
  check(before);
  check(git.files(tree));
  refuseBroken(tree, changes);

  const message = (text: string) => `${text} #${issue}\n\nForge-Issue: ${issue}`;
  const work = git.commit(tree, [baseSha], message("Implement issue"));
  if (!tip) {
    git.push(work, branch);
    return work;
  }

  // The last commit of Forge is its work alone, or a merge that has that work as second parent.
  const last = git.ownCommits(tip, "Forge-Issue", String(issue))[0];
  if (!last) {
    throw new ExplainedError(
      `The branch \`${branch}\` exists, but Forge cannot find its own last commit there. Rename or delete the branch and run again.`,
    );
  }
  // Where the branch is now on main. An older base would undo what the branch got from main.
  const [mainPart = "", ...others] = git.mergeBases(tip, base.tip);
  const lastWork = last.parents[1] ?? last.id;
  const [lastBase = ""] = last.parents[1] ? git.parentsOf(lastWork) : last.parents;
  if (
    !mainPart ||
    others.length > 0 ||
    !git.isAncestor(lastBase, mainPart) ||
    !git.isAncestor(mainPart, baseSha)
  ) {
    throw new ExplainedError(
      `This run started from an older or different commit of \`${base.name}\` than the one in \`${branch}\`, so it could undo newer work. Nothing was pushed. Running the same job again does not help; start a new run. If \`${branch}\` was made for another base branch, rename or delete it first.`,
    );
  }
  // The branch as it would be without people: the old work of Forge on that commit of main. Its
  // conflicts do not matter, because it is only what the two sides are compared with.
  const oldWork = git.merge(lastBase, lastWork, mainPart).tree;
  const withoutPeople = git.commit(oldWork, [mainPart], "Old work");
  // What people did stays, and the new work replaces the old work of Forge.
  const merged = git.merge(withoutPeople, tip, work);
  if (merged.conflicts.length > 0) {
    throw new ExplainedError(
      `The new changes conflict with commits that people made on \`${branch}\`. Those commits are safe and nothing was pushed. Finish that pull request by hand, or rename the branch and run again.\n\n${list(merged.conflicts.map(quote))}`,
    );
  }
  if (merged.tree === git.treeOf(tip)) return tip;
  // Check all that the PR will show, except what people changed. People can add links too.
  const known = new Set([...changes, ...git.changes(oldWork, tip)].map(({ path }) => path));
  const shown = git.changes(baseSha, merged.tree).filter(({ path }) => !known.has(path));
  check(git.files(merged.tree), [...changes, ...shown]);
  refuseBroken(merged.tree, changes);
  const update = git.commit(merged.tree, [tip, work], message("Update the work on issue"));
  git.push(update, branch);
  return update;
}

function refuseProblems(problems: Problem[]) {
  if (problems.length === 0) return;
  throw new ExplainedError(
    `These paths cannot be changed by a run, so nothing was pushed. Change them by hand, or change the issue so that it does not need them, and run again.\n\n${list(problems.map(({ path, reason }) => `${quote(path)} ${reason}`))}`,
  );
}

/** GitHub closes an issue only from a pull request to the default branch, so do not promise it. */
function pullBody(issue: number, base: string, defaultBranch: string): string {
  const about = "Made by Forge. Review it like any other pull request.";
  if (base === defaultBranch) return `Closes #${issue}\n\n${about}`;
  return `For #${issue}\n\n${about}\n\n**Close the issue by hand:** this pull request goes to \`${base}\`, and GitHub closes issues only from pull requests to the default branch.`;
}

/** GitHub refuses a longer one. */
const MAX_TITLE = 256;

/** Splits mentions and issue links with an invisible character, so GitHub does not act on them. */
function plainTitle(title: string): string {
  const text = title.slice(0, 200).replace(/[@#]|GH-|\/(?=\d)/gi, "$&\u200b");
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
}

/** Untrusted text goes in code spans, so it cannot mention people or close issues. */
function list(lines: string[]): string {
  const more = lines.length > 20 ? `\n- and ${lines.length - 20} more` : "";
  return `${lines
    .slice(0, 20)
    .map((line) => `- \`${line}\``)
    .join("\n")}${more}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
