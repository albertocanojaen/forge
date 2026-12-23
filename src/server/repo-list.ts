import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { ExplainedError } from "../core/failure.js";

export const repoName = z
  .string()
  .max(200)
  .regex(/^[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/);

// Other keys stay, because later versions of Forge can add some.
const schema = z.looseObject({ repos: z.array(repoName).default([]) });

/** The one file with the settings of `forge ui`. */
export function configFile(environment: NodeJS.ProcessEnv): string {
  const { XDG_CONFIG_HOME: folder = "" } = environment;
  return join(isAbsolute(folder) ? folder : join(homedir(), ".config"), "forge/config.yaml");
}

/** The repos on the page. Every call reads the file, so a person can edit it too. */
export function createRepoList(file: string) {
  function read(): z.infer<typeof schema> {
    let source = "";
    try {
      source = readFileSync(file, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw new ExplainedError(`Forge cannot read ${file}. Check its permissions and try again.`);
      }
    }
    try {
      return schema.parse(parse(source) ?? {});
    } catch {
      throw new ExplainedError(
        `${file} is not valid. It needs a list "repos" with names such as "owner/name". Fix it, or delete it to start again.`,
      );
    }
  }
  function change(edit: (repos: string[]) => string[]): string[] {
    const settings = read();
    const repos = edit(settings.repos).sort((a, b) => a.localeCompare(b));
    const temporary = `${file}.${process.pid}`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      // In one step, so that the list is never half written.
      writeFileSync(temporary, stringify({ ...settings, repos }), { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      rmSync(temporary, { force: true });
      throw new ExplainedError(`Forge cannot write ${file}. Check its permissions and try again.`);
    }
    return repos;
  }
  // GitHub does not look at capitals in names.
  const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return {
    read: () => read().repos,
    add: (repo: string) => change((all) => [...all.filter((name) => !isSame(name, repo)), repo]),
    remove: (repo: string) => change((all) => all.filter((name) => !isSame(name, repo))),
  };
}
export type RepoList = ReturnType<typeof createRepoList>;
