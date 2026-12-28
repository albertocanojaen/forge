import type { WorkItem } from "../core/work-item.js";
import type { Git } from "./git.js";

/**
 * The newest work of Forge in the history of `tip`, without what people did, and the commit that it
 * started from. The last commit of Forge is its work alone, or a merge with that work as second parent.
 */
export function findOwnWork(git: Git, tip: string, issue: number) {
  const last = git.ownCommits(tip, "Forge-Issue", String(issue))[0];
  if (!last) return undefined;
  const work = last.parents[1] ?? last.id;
  const [base = ""] = last.parents[1] ? git.parentsOf(work) : last.parents;
  return { id: last.id, work, base };
}

/**
 * Writes the earlier work of Forge as a patch for the base commit of this run, so that the agent can
 * go on from it. Gives `false` when there is none, or when it does not fit any more. The commits of
 * people are not in it: `publish` keeps them, and they can have files that an agent may not change.
 */
export function writeEarlierWork(
  git: Git,
  { issue, baseSha }: Pick<WorkItem, "issue" | "baseSha">,
  branch: string,
  file: string,
): boolean {
  git.init(baseSha);
  const tip = git.remoteTip(branch);
  if (!tip) return false;
  git.fetch([baseSha, tip], { history: true });
  const own = findOwnWork(git, tip, issue);
  if (!own?.base) return false;
  const { tree, conflicts } = git.merge(own.base, baseSha, own.work);
  if (conflicts.length > 0 || tree === git.treeOf(baseSha)) return false;
  git.writePatch(baseSha, tree, file);
  return true;
}
