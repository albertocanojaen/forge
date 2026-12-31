import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fetchCommit } from "../github/copy.js";
import { type Journal, unfinished } from "./journal.js";
import { removeTree } from "./workspace.js";

const sourcesFolder = (data: string) => join(data, "sources");
/** The folder of Forge with the commits of a repo that its local runs need. It has no files. */
export const sourceOf = (data: string, repo: string) =>
  join(sourcesFolder(data), createHash("sha256").update(repo.toLowerCase()).digest("hex"));

/** Gets one commit, so that a person needs no clone. The login is only in this call. */
export async function keepCommit(input: {
  data: string;
  repo: string;
  sha: string;
  token: string;
  url?: string | undefined;
}): Promise<string> {
  const { data, repo, sha, token, url = `https://github.com/${repo}.git` } = input;
  const folder = sourceOf(data, repo);
  await fetchCommit({ url, sha, token, folder });
  utimesSync(folder, new Date(), new Date());
  return folder;
}

/** Deletes the ones that no unfinished run needs and that nobody used for a while. */
export function forgetSources(input: { data: string; journal: Journal; before: number }): void {
  const { data, journal, before } = input;
  const folder = sourcesFolder(data);
  // A newer Forge may have runs here that this one does not see.
  if (!existsSync(folder) || journal.paused()) return;
  const used = new Set(
    journal
      .runs()
      .filter(unfinished)
      .map(({ request }) => request.clone),
  );
  for (const name of readdirSync(folder)) {
    const one = join(folder, name);
    if (!used.has(one) && statSync(one).mtimeMs < before) removeTree(one);
  }
}
