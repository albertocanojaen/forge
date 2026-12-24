import { ExplainedError } from "../core/failure.js";
import {
  type Choice,
  checked,
  type HarnessIndex,
  INDEX_FILE,
  parseIndex,
  sourcesOf,
} from "../core/harness.js";
import { type Api, NoAccessError } from "./api.js";
import { readBase, readTexts } from "./repo-files.js";

/** A catalog at one commit. The commit is empty for a folder. */
export type HarnessCatalog = {
  commit: string;
  index: HarnessIndex;
  read: (paths: string[]) => Promise<(string | undefined)[]>;
};

/** The catalog in a repo on GitHub, at its newest commit when none is named. */
export async function openCatalog(
  api: Api,
  repo: string,
  commit?: string,
): Promise<HarnessCatalog> {
  try {
    const sha = commit || (await readBase(api, repo)).sha;
    const read = (paths: string[]) => readTexts(api, repo, sha, paths);
    return { commit: sha, read, index: indexOf(repo, (await read([INDEX_FILE]))[0]) };
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error;
    throw new ExplainedError(
      `Forge cannot read the harness in ${repo}. ${error.message} "forge harness --from OWNER/NAME" uses another one.`,
    );
  }
}

export function indexOf(place: string, text: string | undefined): HarnessIndex {
  if (text !== undefined) return parseIndex(text);
  throw new ExplainedError(
    `${place} has no ${INDEX_FILE}, so it is not a harness. Run "pnpm build" there, or choose another one.`,
  );
}

/** The files for a choice, and each is the one that the index names. */
export async function fetchFiles({ index, read }: HarnessCatalog, choice: Choice) {
  const files = sourcesOf(index, choice);
  const texts = await read(files.map(({ source }) => `built/${source}`));
  return files.map((file, i) => ({ ...file, content: checked(file, texts[i]) }));
}
