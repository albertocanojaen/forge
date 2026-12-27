import { z } from "zod";
import { mergeCosts, readCosts } from "../core/cost.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { READY_LABEL } from "../core/gate.js";
import { kindOf } from "../core/kind.js";
import { type Story, type StoryPull, type StoryRun, storyState } from "../core/stories.js";
import { readFailure, readProof, readRunUrl } from "../report/read-comments.js";
import type { Api } from "./api.js";

/** How many stories the page shows. */
const NEWEST = 30;

const COMMENTS = "nodes { body author { login __typename } }";
const ISSUES = `query ($owner: String!, $name: String!, $labels: [String!]) {
  repository(owner: $owner, name: $name) {
    issues(first: ${NEWEST}, labels: $labels, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title url state createdAt
        labels(first: 50) { nodes { name } }
        comments(last: 30) { ${COMMENTS} }
      }
    }
  }
}`;

const commentsSchema = z.object({
  nodes: z.array(
    z.object({
      body: z.string(),
      author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
    }),
  ),
});
type Comments = z.infer<typeof commentsSchema>;

/** GitHub answers with `null` for a repo that is not there. */
const inRepository = <T extends z.ZodType>(repository: T) =>
  z.object({ data: z.object({ repository: repository.nullable() }).nullish() });

const issuesSchema = inRepository(
  z.object({
    issues: z.object({
      nodes: z.array(
        z.object({
          number: z.int().positive(),
          title: z.string(),
          url: z.url(),
          state: z.string(),
          createdAt: z.string(),
          labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
          comments: commentsSchema,
        }),
      ),
    }),
  }),
);
const pullsSchema = inRepository(
  z.record(
    z.string(),
    z.object({
      nodes: z.array(
        z.object({
          number: z.int().positive(),
          url: z.url(),
          state: z.enum(["OPEN", "CLOSED", "MERGED"]),
          isCrossRepository: z.boolean(),
          comments: commentsSchema,
        }),
      ),
    }),
  ),
);
/** A run of a workflow, as GitHub lists it. */
export const runSchema = z.object({
  html_url: z.url(),
  display_title: z.string(),
  path: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  referenced_workflows: z.array(z.object({ path: z.string() })).nullish(),
});
const runsSchema = z.object({ workflow_runs: z.array(runSchema) });

/** The newest stories of a repo that have a label of Forge, with all that GitHub knows of them. */
export async function readStories(api: Api, repo: string): Promise<Story[]> {
  const [owner, name] = repo.split("/");
  const variables = { owner, name };
  const [issuesAnswer, runsAnswer] = await Promise.all([
    api.query(ISSUES, { ...variables, labels: [READY_LABEL, BLOCKED_LABEL] }, issuesSchema),
    api.get(`repos/${repo}/actions/runs?event=issues&per_page=100`, runsSchema),
  ]);
  const issues = inside(issuesAnswer, repo).issues.nodes;
  if (issues.length === 0) return [];

  // The numbers come from GitHub and are checked above, so they are safe in a query.
  const pullQuery = `query ($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      ${issues
        .map(
          ({ number }) => `i${number}: pullRequests(
        first: 5, headRefName: "forge/issue-${number}", orderBy: { field: CREATED_AT, direction: DESC }
      ) { nodes { number url state isCrossRepository comments(first: 50) { ${COMMENTS} } } }`,
        )
        .join("\n")}
    }
  }`;
  const pulls = inside(await api.query(pullQuery, variables, pullsSchema), repo);
  const runs = runsAnswer.workflow_runs.filter(isForge);

  return issues.map((issue) => {
    // A run has the title of its issue, but not the number. With two of a title, nobody knows.
    const alone = issues.filter(({ title }) => title === issue.title).length === 1;
    const found = runs.find(
      (run) => alone && run.display_title === issue.title && run.created_at >= issue.createdAt,
    );
    const run: StoryRun | undefined = found && {
      url: found.html_url,
      active: found.status !== "completed",
      good: found.conclusion === "success",
    };
    const own = (pulls[`i${issue.number}`]?.nodes ?? []).filter((one) => !one.isCrossRepository);
    const from = own[0];
    const pull: StoryPull | undefined = from && {
      number: from.number,
      url: from.url,
      state: from.state,
    };
    const proofBody = from && ofForge(from.comments).find((body) => readProof(body));
    const proof = proofBody ? readProof(proofBody) : undefined;
    const failure = ofForge(issue.comments).findLast((body) => readFailure(body));
    const labels = issue.labels.nodes.map((label) => label.name);
    const state = storyState({ open: issue.state === "OPEN", labels, run, pull, proof });
    const stopped = state === "stopped" ? failure : undefined;
    const url = run?.url ?? readRunUrl(stopped ?? proofBody ?? failure ?? "");
    return {
      number: issue.number,
      title: issue.title,
      url: issue.url,
      kind: kindOf({ title: issue.title, labels }),
      state,
      pull,
      proof,
      costs: mergeCosts(
        [...ofForge(issue.comments), ...own.flatMap((one) => ofForge(one.comments))].flatMap(
          readCosts,
        ),
      ),
      run: url ? { url } : undefined,
      reason: stopped && readFailure(stopped),
    };
  });
}

function inside<T>(
  answer: { data?: { repository: T | null } | null | undefined },
  repo: string,
): T {
  const repository = answer.data?.repository;
  if (repository) return repository;
  throw new ExplainedError(
    `GitHub has no repo ${repo}, or your login has no access to it. Check the name, or remove it from the list.`,
  );
}

/** Another label starts the workflow too, and then all of its jobs are skipped. */
export const isForge = (run: z.infer<typeof runSchema>) =>
  run.conclusion !== "skipped" &&
  [run.path, ...(run.referenced_workflows ?? []).map(({ path }) => path)].some((path) =>
    /(^|\/)\.github\/workflows\/forge\.yml(@|$)/.test(path),
  );

/** People can copy a comment of Forge, but not its author. */
const ofForge = ({ nodes }: Comments) =>
  nodes.flatMap(({ author, body }) =>
    author?.__typename === "Bot" && author.login === "github-actions" ? [body] : [],
  );
