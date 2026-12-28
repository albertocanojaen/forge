import { parseConfig } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import {
  type Change,
  findBadNames,
  findProblems,
  type Problem,
  quote,
} from "../core/protected-paths.js";
import { brokenText, findBroken } from "../core/restrictions.js";
import type { Git } from "./git.js";

/**
 * What a patch of an agent may do in this project, by the `forge.yml` of the base commit. The same
 * for a run in CI and one on this computer. Every function throws with what a person has to decide.
 */
export function createPatchRules(git: Git, baseSha: string) {
  const { guardrails, restrictions } = parseConfig(git.readFile(baseSha, "forge.yml"));
  const patterns = guardrails.protected_paths;

  /** The files of a tree, and only the changes that came from the agent. */
  function check(tree: string, changes: Change[], files = git.files(tree)) {
    const { links, paths } = files;
    refuseProblems(findProblems({ changes, links, files: paths, patterns }));
  }

  function refuseBroken(tree: string, changed: { path: string }[]) {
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
  }

  return {
    check,
    refuseBroken,
    /** Gives the tree of the base with the patch, when it keeps all rules. */
    apply(patchFile: string): { tree: string; changes: Change[] } {
      // Git gives no clear reason when it refuses a path, so look at the names first.
      const before = git.files(baseSha);
      refuseProblems(findBadNames(git.patchPaths(patchFile), before.links, patterns));
      const tree = git.applyPatch(baseSha, patchFile);
      const changes = git.changes(baseSha, tree);
      if (changes.length === 0) {
        throw new ExplainedError("The patch changes nothing. Run Forge again.");
      }
      check(baseSha, changes, before);
      check(tree, changes);
      refuseBroken(tree, changes);
      return { tree, changes };
    },
  };
}

function refuseProblems(problems: Problem[]) {
  if (problems.length === 0) return;
  throw new ExplainedError(
    `These paths cannot be changed by a run, so nothing was pushed. Change them by hand, or change the issue so that it does not need them, and run again.\n\n${list(problems.map(({ path, reason }) => `${quote(path)} ${reason}`))}`,
  );
}

/** Untrusted text goes in code spans, so it cannot mention people or close issues. */
export function list(lines: string[]): string {
  const more = lines.length > 20 ? `\n- and ${lines.length - 20} more` : "";
  return `${lines
    .slice(0, 20)
    .map((line) => `- \`${line}\``)
    .join("\n")}${more}`;
}
