import { ExplainedError } from "../core/failure.js";
import { quote } from "../core/protected-paths.js";
import type { WorkItem } from "../core/work-item.js";
import { findOwnWork } from "./earlier-work.js";
import { type Git, LOCAL_RUN } from "./git.js";
import { createPatchRules, list } from "./patch-rules.js";

export type PushInput = {
  git: Git;
  workItem: Pick<WorkItem, "issue" | "baseSha">;
  branch: string;
  base: { name: string; tip: string };
  patchFile: string;
  /** When a run in CI started. Work that a person published from a computer after that stays. */
  startedAt?: string | undefined;
  /** For work from the computer of a person: the number of its run there. */
  localRun?: number;
  /** What the branch must have now, or `null` for no branch. Without it, any tip is fine. */
  expected?: string | null;
  /** Gets the commit right before it goes to GitHub, whose answer can get lost. */
  onCommit?: (commit: string) => void;
};

/**
 * Puts a patch on the work branch, for CI and for a local run, and gives the commit that the branch
 * has then. The push never forces, so of two publishers only one can move the branch.
 */
export function pushPatch(input: PushInput): string {
  const { git, workItem, branch, base, patchFile, startedAt, localRun, expected, onCommit } = input;
  const { issue, baseSha } = workItem;
  const tip = git.remoteTip(branch);
  if (expected !== undefined && (tip ?? null) !== expected) throw movedError(branch);
  const push = (commit: string) => {
    onCommit?.(commit);
    try {
      git.push(commit, branch);
    } catch (error) {
      const now = git.remoteTip(branch);
      if (now === commit) return;
      if (now === tip) throw error;
      throw movedError(branch);
    }
  };
  git.fetch(tip ? [baseSha, tip, base.tip] : [baseSha], { history: tip !== undefined });
  const { apply, check, refuseBroken } = createPatchRules(git, baseSha);
  const { tree, changes } = apply(patchFile);

  const message = (text: string) =>
    `${text} #${issue}\n\nForge-Issue: ${issue}${localRun ? `\n${LOCAL_RUN}: ${localRun}` : ""}`;
  const work = git.commit(tree, [baseSha], message("Implement issue"));
  if (!tip) {
    push(work);
    return work;
  }

  const last = findOwnWork(git, tip, issue);
  if (!last) {
    throw new ExplainedError(
      `The branch \`${branch}\` exists, but Forge cannot find its own last commit there. Rename or delete the branch and run again.`,
    );
  }
  if (startedAt && git.localRunOf(last.id) && git.dateOf(last.id) > Date.parse(startedAt)) {
    throw new ExplainedError(
      `A person published a local run of this story while this run worked, so nothing was pushed. Look at the pull request of \`${branch}\`. To replace that work, run again.`,
    );
  }
  // Where the branch is now on main. An older base would undo what the branch got from main.
  const [mainPart = "", ...others] = git.mergeBases(tip, base.tip);
  const { work: lastWork, base: lastBase } = last;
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
  check(merged.tree, [...changes, ...shown]);
  refuseBroken(merged.tree, changes);
  const update = git.commit(merged.tree, [tip, work], message("Update the work on issue"));
  push(update);
  return update;
}

const movedError = (branch: string) =>
  new ExplainedError(
    `Somebody else changed \`${branch}\` at this moment, so nothing was pushed. Look at its pull request before you run again.`,
  );

/** GitHub closes an issue only from a pull request to the default branch, so do not promise it. */
export function pullBody(issue: number, base: string, defaultBranch: string): string {
  const about = "Made by Forge. Review it like any other pull request.";
  if (base === defaultBranch) return `Closes #${issue}\n\n${about}`;
  return `For #${issue}\n\n${about}\n\n**Close the issue by hand:** this pull request goes to \`${base}\`, and GitHub closes issues only from pull requests to the default branch.`;
}

/** GitHub refuses a longer one. */
const MAX_TITLE = 256;

/** Splits mentions and issue links with an invisible character, so GitHub does not act on them. */
export function plainTitle(title: string): string {
  const text = title.slice(0, 200).replace(/[@#]|GH-|\/(?=\d)/gi, "$&\u200b");
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
}
