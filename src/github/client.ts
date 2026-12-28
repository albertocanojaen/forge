import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import type { GateGitHub } from "../core/gate.js";
import { type OpenPullRequest, refusesDrafts, withoutDraft } from "../core/open-pulls.js";
import { START_WINDOW_MS, type StartComment } from "../core/start-setup.js";

/** What `publish` needs from GitHub. */
export type PublishGitHub = {
  /** The open PRs of a branch in this repo, not in a fork. GitHub allows one for each base. */
  openPullRequests(branch: string): Promise<OpenPullRequest[]>;
  /** A normal one, which says so, in a repo that has no drafts. */
  createDraftPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<number>;
};

/** `author` is `undefined` when the account is gone. */
export type Comment = { id: number; author: string | undefined; body: string };

/** What `report` needs from GitHub. */
export type ReportGitHub = {
  /** Also for a pull request, which GitHub counts as an issue. */
  comment(issue: number, body: string): Promise<void>;
  /** All comments, oldest first. */
  listComments(issue: number): Promise<Comment[]>;
  updateComment(id: number, body: string): Promise<void>;
  addLabel(issue: number, label: string): Promise<void>;
  /** Also fine when the issue does not have the label. */
  removeLabel(issue: number, label: string): Promise<void>;
};

/** What a run that only verifies needs from GitHub. */
export type VerifyGitHub = {
  /** `repo` is the one of its branch, or `null` when that is gone. */
  pullRequest(number: number): Promise<{
    open: boolean;
    head: { branch: string; sha: string; repo: string | null };
    base: string;
    body: string;
  }>;
  issue(number: number): Promise<{ title: string; body: string | null }>;
};

/** Other characters cannot be in a header, and the error of `fetch` would show the whole token. */
export const tokenSchema = z.string().regex(/^[\x21-\x7e]+$/);

export type ClientOptions = {
  apiUrl: string;
  /** "owner/name" */
  repo: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const permissionSchema = z.object({
  permission: z.string(),
  user: z.object({ id: z.int() }),
});

const pullRequestSchema = z.object({
  number: z.int().positive(),
  head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
});

const openPullRequestsSchema = z.array(
  pullRequestSchema.extend({ base: z.object({ ref: z.string() }) }),
);

const onePullSchema = z.object({
  state: z.string(),
  body: z.string().nullable(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  base: z.object({ ref: z.string() }),
});
const issueSchema = z.object({ title: z.string(), body: z.string().nullable() });

const refSchema = z.object({
  ref: z.string(),
  object: z.object({
    type: z.literal("commit"),
    sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  }),
});

const commentsSchema = z.array(
  z.object({
    id: z.int().positive(),
    user: z.object({ login: z.string() }).nullable(),
    body: z.string().nullish(),
  }),
);
const datedCommentsSchema = z.array(
  z.object({
    user: z.object({ id: z.int().positive() }).nullable(),
    body: z.string().nullish(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
  }),
);
const PAGE = 100;

export function createGitHubClient(
  options: ClientOptions,
): Omit<GateGitHub, "openBlockers"> & PublishGitHub & ReportGitHub & VerifyGitHub {
  const { apiUrl, repo, token, fetch: send = fetch, timeoutMs = 10_000 } = options;

  /** Gives the status and text, or rejects on a network error, a redirect or a timeout. */
  async function request(path: string, accept: string, body?: unknown, method?: string) {
    const response = await send(`${apiUrl}/repos/${repo}/${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        "user-agent": "forge",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, text: await response.text() };
  }

  function expectStatus(actual: number, expected: number, action: string) {
    if (actual !== expected) {
      throw new ExplainedError(
        `GitHub answered ${actual} when Forge tried to ${action}. Check the token permissions of the job and run again.`,
      );
    }
  }

  const JSON_TYPE = "application/vnd.github+json";

  return {
    async permissionOf(login, userId) {
      const path = `collaborators/${encodeURIComponent(login)}/permission`;
      const { status, text } = await request(path, JSON_TYPE);
      expectStatus(status, 200, "check a permission");
      const { permission, user } = permissionSchema.parse(JSON.parse(text));
      if (user.id !== userId) {
        throw new Error("GitHub answered for another person. Add the label again.");
      }
      return permission;
    },

    async readFile(path, ref) {
      const { status, text } = await request(
        `contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
        "application/vnd.github.raw+json",
      );
      if (status === 404) {
        // GitHub says the same when the job may not read the repo. Then this is a 404 too.
        const root = await request(`contents/?ref=${encodeURIComponent(ref)}`, JSON_TYPE);
        expectStatus(root.status, 200, "read the files of the repo");
        return undefined;
      }
      expectStatus(status, 200, `read ${path}`);
      return text;
    },

    async branchTip(branch) {
      const name = branch.split("/").map(encodeURIComponent).join("/");
      const { status, text } = await request(`git/ref/heads/${name}`, JSON_TYPE);
      if (status === 404) return undefined;
      expectStatus(status, 200, "look for the base branch");
      const { ref, object } = refSchema.parse(JSON.parse(text));
      if (ref !== `refs/heads/${branch}`) throw new Error("GitHub answered for another branch.");
      return object.sha;
    },

    async comment(issue, body) {
      const { status } = await request(`issues/${issue}/comments`, JSON_TYPE, { body });
      expectStatus(status, 201, `comment on #${issue}`);
    },

    async listComments(issue) {
      const comments: Comment[] = [];
      for (let page = 1; ; page += 1) {
        const path = `issues/${issue}/comments?per_page=${PAGE}&page=${page}`;
        const { status, text } = await request(path, JSON_TYPE);
        expectStatus(status, 200, `read the comments of #${issue}`);
        const found = commentsSchema.parse(JSON.parse(text));
        for (const { id, user, body } of found) {
          comments.push({ id, author: user?.login, body: body ?? "" });
        }
        if (found.length < PAGE) return comments;
      }
    },

    async commentsBefore(issue, at) {
      const since = new Date(Date.parse(at) - START_WINDOW_MS).toISOString();
      const comments: StartComment[] = [];
      for (let page = 1; ; page += 1) {
        const path = `issues/${issue}/comments?since=${since}&per_page=${PAGE}&page=${page}`;
        const { status, text } = await request(path, JSON_TYPE);
        expectStatus(status, 200, `read the comments of #${issue}`);
        const found = datedCommentsSchema.parse(JSON.parse(text));
        for (const { user, body, created_at, updated_at } of found) {
          const dates = { createdAt: created_at, updatedAt: updated_at };
          comments.push({ author: user?.id, body: body ?? "", ...dates });
        }
        if (found.length < PAGE) return comments;
      }
    },

    async updateComment(id, body) {
      const { status } = await request(`issues/comments/${id}`, JSON_TYPE, { body }, "PATCH");
      expectStatus(status, 200, "update its comment");
    },

    async addLabel(issue, label) {
      const { status } = await request(`issues/${issue}/labels`, JSON_TYPE, { labels: [label] });
      expectStatus(status, 200, "add a label to the issue");
    },

    async removeLabel(issue, label) {
      const path = `issues/${issue}/labels/${encodeURIComponent(label)}`;
      const { status } = await request(path, JSON_TYPE, undefined, "DELETE");
      if (status !== 404) expectStatus(status, 200, "remove a label from the issue");
    },

    async openPullRequests(branch) {
      const head = encodeURIComponent(`${repo.split("/")[0]}:${branch}`);
      const { status, text } = await request(`pulls?state=open&head=${head}`, JSON_TYPE);
      expectStatus(status, 200, "look for the pull request");
      return openPullRequestsSchema
        .parse(JSON.parse(text))
        .filter(
          ({ head }) =>
            head.ref === branch && head.repo?.full_name.toLowerCase() === repo.toLowerCase(),
        )
        .map(({ number, base }) => ({ number, base: base.ref }));
    },

    async pullRequest(number) {
      const { status, text } = await request(`pulls/${number}`, JSON_TYPE);
      expectStatus(status, 200, `read #${number}`);
      const { state, body, head, base } = onePullSchema.parse(JSON.parse(text));
      return {
        ...{ open: state === "open", base: base.ref, body: body ?? "" },
        head: { branch: head.ref, sha: head.sha, repo: head.repo?.full_name ?? null },
      };
    },

    async issue(number) {
      const { status, text } = await request(`issues/${number}`, JSON_TYPE);
      expectStatus(status, 200, `read #${number}`);
      return issueSchema.parse(JSON.parse(text));
    },

    async createDraftPullRequest(input) {
      let { status, text } = await request("pulls", JSON_TYPE, { ...input, draft: true });
      if (refusesDrafts(status, text)) {
        const body = withoutDraft(input.body);
        ({ status, text } = await request("pulls", JSON_TYPE, { ...input, body }));
      }
      expectStatus(
        status,
        201,
        'open a draft pull request (the repo setting "Allow GitHub Actions to create and approve pull requests" must be on)',
      );
      return pullRequestSchema.parse(JSON.parse(text)).number;
    },
  };
}
