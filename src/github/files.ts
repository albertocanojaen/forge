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

export type RepoBranches = {
  /** The default one first. */
  branches: string[];
  /** There are more than Forge reads. */
  cut: boolean;
};

const BRANCHES = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    refs(refPrefix: "refs/heads/", first: 100, after: $after) {
      nodes { name }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
const branchesSchema = z.object({
  data: z.object({
    repository: z
      .object({
        defaultBranchRef: z.object({ name: z.string() }).nullable(),
        refs: z.object({
          nodes: z.array(z.object({ name: z.string() })),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        }),
      })
      .nullable(),
  }),
});
/** Of 100 branches. Nobody chooses from a longer list, and the page asks every minute. */
const MOST_PAGES = 10;

export async function readBranches(api: Api, repo: string): Promise<RepoBranches> {
  const [owner, name] = repo.split("/");
  const names: string[] = [];
  const read = (after: string | null) =>
    api.query(BRANCHES, { owner, name, after }, branchesSchema);
  let first: string | undefined;
  let after: string | null = null;
  for (let page = 0; page < MOST_PAGES; page++) {
    const answer: Awaited<ReturnType<typeof read>> = await read(after);
    const { repository } = answer.data;
    if (!repository) throw new NoAccessError(404);
    const { defaultBranchRef, refs } = repository;
    first = defaultBranchRef?.name;
    names.push(...refs.nodes.map((one) => one.name));
    after = refs.pageInfo.hasNextPage ? refs.pageInfo.endCursor : null;
    if (!after) break;
  }
  const others = names.filter((one) => one !== first);
  return { branches: [...(first ? [first] : []), ...others], cut: after !== null };
}

const isGone = (error: unknown) => error instanceof NoAccessError && error.status === 404;
const goneText = (repo: string, branch: string) =>
  `The branch ${branch} is not in ${repo} any more. Choose another one from the list.`;

/** All files of a branch, in one request. Without a name it is the default branch. */
export async function readTree(api: Api, repo: string, name?: string): Promise<RepoTree> {
  const { branch, sha } = await readBase(api, repo, name).catch((error) => {
    if (name && isGone(error)) throw new ExplainedError(goneText(repo, name));
    throw error;
  });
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

/** One file of a branch, ready to be shown. Without a name it is the default branch. */
export async function readFile(
  api: Api,
  repo: string,
  path: string,
  branch?: string,
): Promise<RepoFile> {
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
      `repos/${repo}/contents/${place}${branch ? `?ref=${encodeURIComponent(`refs/heads/${branch}`)}` : ""}`,
      fileSchema.or(z.undefined().catch(undefined)),
    );
  } catch (error) {
    if (!isGone(error)) throw error;
  }
  if (!file) {
    throw new ExplainedError(
      `There is no file ${path} on ${branch ? `the branch ${branch}` : "the default branch"} of ${repo}. Load the files again, or choose another branch.`,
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
