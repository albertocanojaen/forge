import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { parseConfig } from "./core/config.js";
import { brokenText, findBroken } from "./core/restrictions.js";
import { createGit } from "./github/git.js";

export type CheckOptions = { args: string[]; folder: string; log: (line: string) => void };

/** `forge check`: 0 when the commit keeps the restrictions of `forge.yml`. Runs nothing of the repo. */
export function check({ args, folder, log }: CheckOptions): number {
  try {
    const { values } = parseArgs({ args, options: { base: { type: "string" } } });
    const lookUp = (...words: string[]) =>
      execFileSync("git", ["rev-parse", ...words], { cwd: folder, encoding: "utf8" }).trim();
    const git = createGit(lookUp("--absolute-git-dir"), "", "");
    const idOf = (name: string) =>
      lookUp("--verify", "--quiet", "--end-of-options", `${name}^{commit}`);
    const head = idOf("HEAD");
    const base = values.base === undefined ? undefined : git.mergeBases(idOf(values.base), head)[0];
    if (values.base !== undefined && !base) {
      throw new Error(`"${values.base}" and this commit have no history in common.`);
    }
    // Of the base, so that a change cannot remove the restriction that it breaks.
    const source = (base && git.text(base, "forge.yml")) || git.text(head, "forge.yml");
    const { restrictions } = parseConfig(source);
    const paths = base ? git.changes(base, head).map(({ path }) => path) : git.files(head).paths;
    const broken = findBroken(
      restrictions,
      paths.map((path) => ({
        path,
        before: base && git.text(base, path),
        after: git.text(head, path),
      })),
    );
    const checked = restrictions.filter(({ checks }) => checks).length;
    if (broken.length === 0) {
      log(
        `${paths.length} files keep the ${checked} restrictions with a check. A person checks the other ${restrictions.length - checked}.`,
      );
      return 0;
    }
    log(
      `This breaks restrictions of the project. Change the code. If a restriction is wrong, change it in forge.yml first, in a pull request of its own.\n\n${brokenText(broken)}`,
    );
    return 1;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`Error: ${reason}\nRun "forge check" or "forge check --base BRANCH" in a Git repo.`);
    return 2;
  }
}
