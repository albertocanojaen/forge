import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { withoutDraft } from "../core/open-pulls.js";
import { type Api, NoAccessError, NoDraftsError } from "./api.js";

const shaSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

export type Base = { branch: string; sha: string };

export async function defaultBranch(api: Api, repo: string): Promise<string> {
  const schema = z.object({ default_branch: z.string().min(1) });
  return (await api.get(`repos/${repo}`, schema)).default_branch;
}

/** A branch and its newest commit. Without a name it is the default branch. */
export async function readBase(api: Api, repo: string, name?: string): Promise<Base> {
  const branch = name ?? (await defaultBranch(api, repo));
  const path = branch.split("/").map(encodeURIComponent).join("/");
  const { object } = await api.get(
    `repos/${repo}/git/ref/heads/${path}`,
    z.object({ object: z.object({ sha: shaSchema }) }),
  );
  return { branch, sha: object.sha };
}

const treeSchema = z.object({
  tree: z.array(z.object({ path: z.string(), type: z.string(), mode: z.string() })),
  truncated: z.boolean(),
});

/** The names in a folder at a commit. Empty when there is no such folder. */
export async function listFolder(api: Api, repo: string, sha: string, folder = "") {
  try {
    const place = encodeURIComponent(folder ? `${sha}:${folder}` : sha);
    return (await api.get(`repos/${repo}/git/trees/${place}`, treeSchema)).tree;
  } catch (error) {
    if (folder && error instanceof NoAccessError && error.status === 404) return [];
    throw error;
  }
}

const fileSchema = z.object({
  type: z.string(),
  encoding: z.string().optional(),
  content: z.string().optional(),
});

/** The text of a normal file at a commit, or `undefined` when there is none. */
export async function readText(api: Api, repo: string, sha: string, path: string) {
  let file: z.infer<typeof fileSchema>;
  try {
    const place = path.split("/").map(encodeURIComponent).join("/");
    file = await api.get(`repos/${repo}/contents/${place}?ref=${sha}`, fileSchema);
  } catch (error) {
    if (error instanceof NoAccessError && error.status === 404) return undefined;
    throw error;
  }
  // GitHub leaves out the content of a file above 1 MB.
  if (file.type !== "file" || file.encoding !== "base64" || file.content === undefined) {
    throw new ExplainedError(
      `${path} in ${repo} is a link, a folder or very large, so Forge cannot use it. Replace it and try again.`,
    );
  }
  return Buffer.from(file.content, "base64").toString("utf8");
}

const blobSchema = z.object({ text: z.string().nullable(), isTruncated: z.boolean() });
/** GitHub answers this many at once without trouble. */
const TEXTS = 50;

/** The texts of many files at a commit, in few requests. `undefined` for each that is not there. */
export async function readTexts(api: Api, repo: string, sha: string, paths: string[]) {
  const [owner, name] = repo.split("/");
  const read = async (some: string[]) => {
    const query = `query($owner: String!, $name: String!${some.map((_, i) => `, $p${i}: String!`).join("")}) {
      repository(owner: $owner, name: $name) {
        ${some.map((_, i) => `f${i}: object(expression: $p${i}) { ... on Blob { text isTruncated } }`).join("\n")}
      }
    }`;
    const places = Object.fromEntries(some.map((path, i) => [`p${i}`, `${sha}:${path}`]));
    const { data } = await api.query(
      query,
      { owner, name, ...places },
      z.object({
        data: z.object({
          // A folder has no fields here.
          repository: z.record(z.string(), blobSchema.or(z.strictObject({})).nullable()).nullable(),
        }),
      }),
    );
    if (!data.repository) throw new NoAccessError(404);
    return some.map((path, i) => {
      const file = data.repository?.[`f${i}`];
      if (!file) return undefined;
      if ("text" in file && file.text !== null && !file.isTruncated) return file.text;
      throw new ExplainedError(
        `${path} in ${repo} is not a text, or very large, so Forge cannot use it. Replace it and try again.`,
      );
    });
  };
  const parts = Array.from({ length: Math.ceil(paths.length / TEXTS) }, (_, i) =>
    paths.slice(i * TEXTS, (i + 1) * TEXTS),
  );
  return (await Promise.all(parts.map(read))).flat();
}

const madeSchema = z.object({ sha: shaSchema });

/** Puts files on a new branch and opens a PR to the one of `base`. It changes no other branch. */
export async function openPull(
  api: Api,
  repo: string,
  input: {
    base: Base;
    /** Without a content, the file is deleted. */
    files: { path: string; content: string | null }[];
    name: string;
    title: string;
    body: string;
    /** A draft says that a person must read it first. */
    draft?: boolean;
  },
): Promise<{ number: number; url: string }> {
  const { base, files, title, body, draft } = input;
  const git = `repos/${repo}/git`;
  let branch: string;
  try {
    const { tree: old } = await api.get(
      `${git}/commits/${base.sha}`,
      z.object({ tree: madeSchema }),
    );
    const entries = files.map(({ path, content }) => ({
      ...{ path, mode: "100644", type: "blob" },
      ...(content === null ? { sha: null } : { content }),
    }));
    const tree = await api.post(`${git}/trees`, madeSchema, { base_tree: old.sha, tree: entries });
    const commit = await api.post(`${git}/commits`, madeSchema, {
      message: title,
      tree: tree.sha,
      parents: [base.sha],
    });
    // The commit has the time in it, so the name is new. GitHub refuses one that exists.
    branch = `forge-ui/${input.name}-${commit.sha.slice(0, 10)}`;
    await api.post(`${git}/refs`, z.unknown(), { ref: `refs/heads/${branch}`, sha: commit.sha });
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error;
    throw new ExplainedError(
      `GitHub did not let your login add a branch to ${repo}. You need write access, and the right to change workflows. Run \`gh auth refresh -s repo,workflow\` in a terminal and try again.`,
    );
  }
  try {
    const open = (change: object) =>
      api.post(`repos/${repo}/pulls`, z.object({ number: z.int().positive(), html_url: z.url() }), {
        title,
        body,
        head: branch,
        base: base.branch,
        ...change,
      });
    const pull = await open(draft ? { draft } : {}).catch((error) => {
      if (error instanceof NoDraftsError) return open({ body: withoutDraft(body) });
      throw error;
    });
    return { number: pull.number, url: pull.html_url };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ExplainedError(
      `The change is on the branch \`${branch}\`, but the pull request could not be opened. ${reason} You can also open it from that branch on GitHub.`,
    );
  }
}
