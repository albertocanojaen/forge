/** The addresses of the page. They are after "#", because the one of the server has the token. */
export const repoLink = (repo: string, view = "") => `#/w/${repo}${view && `/${view}`}`;
export const storyLink = (repo: string, story: number) => repoLink(repo, `s/${story}`);

/** Of a workspace: some repos that share a limit. */
export const groupLink = (name: string, view = "") =>
  `#/g/${encodeURIComponent(name)}${view && `/${view}`}`;

/** A page that is not moved yet. */
export const oldLink = (hash: string) => `old/#${hash}`;
