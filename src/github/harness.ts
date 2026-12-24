import { ExplainedError } from "../core/failure.js";
import {
  type Choice,
  checked,
  type HarnessIndex,
  INDEX_FILE,
  parseIndex,
  type SourceFile,
  sourcesOf,
} from "../core/harness.js";
import { type Api, NoAccessError } from "./api.js";
import { readBase, readText } from "./repo-files.js";

/** A catalog at one commit. The commit is empty for a folder. */
export type HarnessCatalog = {
  commit: string;
  index: HarnessIndex;
  read: (path: string) => Promise<string | undefined>;
};

/** The catalog in a repo on GitHub, at its newest commit when none is named. */
export async function openCatalog(
  api: Api,
  repo: string,
  commit?: string,
): Promise<HarnessCatalog> {
  try {
    const sha = commit || (await readBase(api, repo)).sha;
    const read = (path: string) => readText(api, repo, sha, path);
    return { commit: sha, read, index: indexOf(repo, await read(INDEX_FILE)) };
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
export const fetchFiles = ({ index, read }: HarnessCatalog, choice: Choice) =>
  Promise.all(
    sourcesOf(index, choice).map(async (file: SourceFile) => ({
      ...file,
      content: checked(file, await read(`built/${file.source}`)),
    })),
  );
