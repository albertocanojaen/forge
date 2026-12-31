import { z } from "zod";
import { READY_LABEL } from "../core/gate.js";
import type { History } from "../core/history.js";
import type { Api } from "./api.js";
import {
  COMMENTS,
  commentsSchema,
  inRepository,
  inside,
  isShown,
  issueSchema,
  pullSchema,
  readPulls,
  readRuns,
  STORY_LABELS,
  storyOf,
} from "./stories.js";

const PAGE = 50;
const MAX_PAGES = 20;

// The first run starts when the story gets its label, so the time of that label is its start.
const ISSUES = `query ($owner: String!, $name: String!, $labels: [String!], $since: DateTime!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: ${PAGE}, after: $after, labels: $labels, filterBy: { since: $since }, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url state createdAt body closedAt
        labels(first: 50) { nodes { name } }
        comments(last: 50) { totalCount ${COMMENTS} }
        timelineItems(first: 50, itemTypes: LABELED_EVENT) {
          nodes { ... on LabeledEvent { createdAt label { name } } }
        }
      }
    }
  }
}`;
const counted = commentsSchema.extend({ totalCount: z.int() });
const pageSchema = inRepository(
  z.object({
    issues: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      nodes: z.array(
        issueSchema.extend({
          comments: counted,
          body: z.string().optional(),
          closedAt: z.string().nullish(),
          timelineItems: z.object({
            nodes: z.array(
              z.object({ createdAt: z.string(), label: z.object({ name: z.string() }) }),
            ),
          }),
        }),
      ),
    }),
  }),
);
type Issues = NonNullable<NonNullable<z.infer<typeof pageSchema>["data"]>["repository"]>["issues"];
type Issue = Issues["nodes"][number];
const mergedSchema = pullSchema.extend({
  comments: counted,
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullish(),
});

/** All stories of a repo with a label of Forge that changed since a time, the oldest first. */
export async function readHistory(
  api: Api,
  repo: string,
  since: Date,
  /** Without them, no story counts as running. The gate may not read them, and needs only old ones. */
  known?: Awaited<ReturnType<typeof readRuns>>,
): Promise<History> {
  const [owner, name] = repo.split("/");
  const found = new Map<number, Issue>();
  const runs = known ?? (await readRuns(api, repo));
  let after: string | null = null;
  let more = true;
  for (let page = 0; more && page < MAX_PAGES; page++) {
    const variables: Record<string, unknown> = {
      owner,
      name,
      labels: STORY_LABELS,
      since: since.toISOString(),
      after,
    };
    const answer = await api.query(ISSUES, variables, pageSchema);
    const issues: Issues = inside(answer, repo).issues;
    for (const issue of issues.nodes) found.set(issue.number, issue);
    after = issues.pageInfo.endCursor;
    more = issues.pageInfo.hasNextPage;
  }

  const issues = [...found.values()];
  let complete = !more;
  const stories: History["stories"] = [];
  for (let start = 0; start < issues.length; start += PAGE) {
    const part = issues.slice(start, start + PAGE);
    const pulls = await readPulls(api, repo, part, mergedSchema, "mergedAt closedAt", "totalCount");
    for (const issue of part) {
      const own = pulls.get(issue.number) ?? [];
      const comments = [issue.comments, ...own.map((one) => one.comments)];
      if (comments.some(({ totalCount, nodes }) => totalCount > nodes.length)) complete = false;
      const first = issue.timelineItems.nodes.find(({ label }) => label.name === READY_LABEL);
      const [last] = own;
      const merged = last?.mergedAt;
      const ms = first && merged ? Date.parse(merged) - Date.parse(first.createdAt) : -1;
      stories.push({
        ...storyOf(issue, issues, own, runs),
        ...{ msToMerge: ms < 0 ? null : ms, body: issue.body, startedAt: first?.createdAt },
        finishedAt: merged ?? issue.closedAt ?? last?.closedAt ?? undefined,
      });
    }
  }
  return { stories: stories.filter(isShown), complete };
}
