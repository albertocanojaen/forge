export type OpenPullRequest = { number: number; base: string };

/** The branch that a run pushes its work to. */
export const workBranch = (issue: number) => `forge/issue-${issue}`;

/**
 * Why a run for `base` cannot use the open PRs of its work branch, or `undefined` when it can.
 * A push would fill a PR to another branch with commits that are not its own.
 */
export function openPullsProblem(
  pulls: OpenPullRequest[],
  branch: string,
  base: string,
): string | undefined {
  if (pulls.length > 1) {
    const all = pulls.map((pull) => `#${pull.number} to \`${pull.base}\``).join(", ");
    return `The branch \`${branch}\` has more than one open pull request: ${all}. A push would change all of them, so nothing was pushed. Close all but the one to \`${base}\`, and run again.`;
  }
  const [open] = pulls;
  if (!open || open.base === base) return undefined;
  return `Pull request #${open.number} of \`${branch}\` goes to \`${open.base}\`, but this run works from \`${base}\`. Nothing was pushed. Close that pull request, rename or delete its branch, and run again.`;
}

/** What GitHub says for a private repo of a free account. */
export const refusesDrafts = (status: number, text: string): boolean =>
  status === 422 && /draft pull requests are not supported/i.test(text);

/** The text of a normal pull request in such a repo, where nothing else holds back a merge. */
export const withoutDraft = (body: string): string =>
  `**Review this before you merge it.** This repo has no draft pull requests, so GitHub does not hold it back.\n\n${body}`;
