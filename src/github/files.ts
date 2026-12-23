import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { type Api, NoAccessError } from "./api.js";
import { readBase } from "./repo-files.js";

export type RepoTree = {
  branch: string;
  /** The paths of all files, without those of submodules. */
  files: string[];
  /** GitHub leaves out a part of a very large repo. */
  cut: boolean;
};

export type RepoFile =
  | { kind: "text"; text: string }
  /** As a `data:` address, which cannot run anything in an <img>. */
  | { kind: "image"; url: string }
  | { kind: "large" | "binary" };

const treeSchema = z.object({
  tree: z.array(z.object({ path: z.string(), type: z.string() })),
  truncated: z.boolean(),
});

/** All files of the default branch, in one request. */
export async function readTree(api: Api, repo: string): Promise<RepoTree> {
  const { branch, sha } = await readBase(api, repo);
  const { tree, truncated } = await api.get(
    `repos/${repo}/git/trees/${sha}?recursive=1`,
    treeSchema,
  );
  const files = tree.flatMap(({ path, type }) => (type === "blob" ? [path] : []));
  return { branch, files, cut: truncated };
}

const fileSchema = z.object({
  type: z.literal("file"),
  encoding: z.string(),
  content: z.string(),
});

const IMAGES: Record<string, string> = {
  avif: "image/avif",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

/** One file of the default branch, ready to be shown. */
export async function readFile(api: Api, repo: string, path: string): Promise<RepoFile> {
  const names = path.split("/");
  // An address with ".." would ask GitHub for something else.
  if (names.some((name) => name === "" || name === "." || name === "..")) {
    throw new ExplainedError("This is not the path of a file. Choose one from the list.");
  }
  const place = names.map(encodeURIComponent).join("/");
  let file: z.infer<typeof fileSchema> | undefined;
  try {
    // Something else than a file has another answer.
    file = await api.get(
      `repos/${repo}/contents/${place}`,
      fileSchema.or(z.undefined().catch(undefined)),
    );
  } catch (error) {
    if (!(error instanceof NoAccessError && error.status === 404)) throw error;
  }
  if (!file) {
    throw new ExplainedError(
      `There is no file ${path} on the default branch of ${repo} any more. Load the files again.`,
    );
  }
  // GitHub leaves out the content of a file above 1 MB.
  if (file.encoding !== "base64") return { kind: "large" };
  return contentOf(path, Buffer.from(file.content, "base64"));
}

/** What the page shows of a file. */
export function contentOf(path: string, content: Buffer): RepoFile {
  const image = IMAGES[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? ""];
  if (image) return { kind: "image", url: `data:${image};base64,${content.toString("base64")}` };
  if (content.includes(0)) return { kind: "binary" };
  try {
    return { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(content) };
  } catch {
    return { kind: "binary" };
  }
}
