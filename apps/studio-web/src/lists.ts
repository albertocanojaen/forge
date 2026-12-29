import type { Workspace } from "../../../src/server/repo-list.js";
import { queries, useLoad } from "./api.js";

export type Repos = { repos: string[] };
export type Groups = {
  workspaces: Workspace[];
  /** The repos without a workspace, such as those from an older Forge. */
  free: string[];
};

/** Often, because it also shows whether Forge still runs. */
export const useRepos = () => useLoad<Repos>("repos", () => 30);
export const useGroups = () => useLoad<Groups>("workspaces", () => 30);

/** What the server answered to a change. */
export function setRepos(answer: Repos) {
  queries.setQueryData(["repos"], answer);
  // Removing a repo also takes it out of its workspace.
  return queries.invalidateQueries({ queryKey: ["workspaces"] });
}
export const setGroups = (answer: Groups) => queries.setQueryData(["workspaces"], answer);

export const has = (repos: string[], repo: string) =>
  repos.some((other) => other.toLowerCase() === repo.toLowerCase());
