import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ExplainedError } from "../core/failure.js";
import { TEMPLATE_FILE } from "../core/template.js";
import type { Api } from "../github/api.js";
import { fetchCommit } from "../github/new-repo.js";
import { readBase } from "../github/repo-files.js";
import { createTemplates } from "../templates.js";
import type { RepoList } from "./repo-list.js";

export type OwnTemplatesOptions = {
  /** Has a folder for each commit of a template. */
  root: string;
  api: Api;
  token: () => Promise<string>;
  repos: RepoList;
  urlOf?: (repo: string) => string;
};

/** The templates of Forge and those that a person added. */
export function createOwnTemplates(options: OwnTemplatesOptions) {
  const { root, api, token, repos } = options;
  const { urlOf = (repo) => `https://github.com/${repo}.git` } = options;
  const folderOf = (repo: string, sha: string) => join(root, ...repo.toLowerCase().split("/"), sha);
  const templates = createTemplates({
    own: () => repos.templates().map((one) => ({ ...one, folder: folderOf(one.repo, one.sha) })),
  });
  return {
    ...templates,
    /** Gets the newest commit of a repo. Later ones do not count until a person adds it again. */
    async add(repo: string): Promise<void> {
      const { sha } = await readBase(api, repo);
      const folder = folderOf(repo, sha);
      if (!existsSync(folder)) {
        mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
        const part = mkdtempSync(`${folder}.`);
        try {
          await fetchCommit(part, { commit: sha, url: urlOf(repo), token: await token() });
          if (!existsSync(join(part, TEMPLATE_FILE))) {
            throw new ExplainedError(
              `${repo} has no ${TEMPLATE_FILE} in its root folder. Add one with "name", "description" and "commands", and try again.`,
            );
          }
          // Says what is wrong before the template is in the list.
          templates.readAt(part, repo);
          renameSync(part, folder);
        } finally {
          rmSync(part, { recursive: true, force: true });
        }
      }
      repos.setTemplate(repo, sha);
    },
    remove(repo: string): void {
      const users = templates.usersOf(repo);
      if (users.length > 0) {
        throw new ExplainedError(`${users.join(", ")} extends ${repo}. Remove that one first.`);
      }
      repos.setTemplate(repo);
      rmSync(dirname(folderOf(repo, "x")), { recursive: true, force: true });
    },
  };
}
export type OwnTemplates = ReturnType<typeof createOwnTemplates>;
