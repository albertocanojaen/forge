/** The addresses of the page. They are after "#", because the one of the server has the token. */
export const repoLink = (repo: string, view = "") => `#/w/${repo}${view && `/${view}`}`;
export const storyLink = (repo: string, story: number) => repoLink(repo, `s/${story}`);
/** A run on this computer, by its number here. */
export const localRunLink = (repo: string, run: number) => repoLink(repo, `here/${run}`);
export const planLink = (repo: string, plan: number) => repoLink(repo, `plans/${plan}`);

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
/** Without a branch it is the default one. The quotes keep a name such as "123" a text. */
export const fileLink = (repo: string, path: string, branch?: string) =>
  repoLink(repo, `files/${encodePath(path)}`) +
  (branch ? `?branch=${encodeURIComponent(JSON.stringify(branch))}` : "");

/** Of a workspace: some repos that share a limit. */
export const groupLink = (name: string, view = "") =>
  `#/g/${encodeURIComponent(name)}${view && `/${view}`}`;

export const NEW_GROUP = "#/groups/new";
export const ADD_REPO = "#/new";
export const NEW_PROJECT = "#/new/project";
export const TEMPLATES = "#/new/templates";
export const NEW_TEMPLATE = "#/new/template";
export const BACKGROUND = "#/background";
