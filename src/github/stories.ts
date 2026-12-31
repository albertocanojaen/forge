import { z } from "zod";
import { mergeCosts, readCosts } from "../core/cost.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { readMoved } from "../core/follow-up.js";
import { READY_LABEL } from "../core/gate.js";
import { kindOf } from "../core/kind.js";
import { askedAbout } from "../core/questions.js";
import { mergeRecords, readRecords } from "../core/run-record.js";
import {
  proofFor,
  type Story,
  type StoryPull,
  type StoryRun,
  storyState,
  TRACKED_LABEL,
} from "../core/stories.js";
import { hasQuestions, readFailure, readProof, readRunUrl } from "../report/read-comments.js";
import { type Api, TooManyError } from "./api.js";

/** How many stories the page shows. */
const NEWEST = 30;

export const COMMENTS = "nodes { body authorAssociation author { login __typename } }";
const PULL = "number url state isCrossRepository headRefOid";
/** What makes an issue a story. */
export const STORY_LABELS = [READY_LABEL, BLOCKED_LABEL, TRACKED_LABEL];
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

export const commentsSchema = z.object({
  nodes: z.array(
    z.object({
      body: z.string(),
      authorAssociation: z.string().optional(),
      author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
    }),
  ),
});
type Comments = z.infer<typeof commentsSchema>;

/** GitHub answers with `null` for a repo that is not there. */
export const inRepository = <T extends z.ZodType>(repository: T) =>
  z.object({ data: z.object({ repository: repository.nullable() }).nullish() });

export const issueSchema = z.object({
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  state: z.string(),
  createdAt: z.string(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  comments: commentsSchema,
});
type Issue = z.infer<typeof issueSchema>;
const issuesSchema = inRepository(z.object({ issues: z.object({ nodes: z.array(issueSchema) }) }));
export const pullSchema = z.object({
  number: z.int().positive(),
  url: z.url(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isCrossRepository: z.boolean(),
  /** The newest commit. */
  headRefOid: z.string().optional(),
  comments: commentsSchema,
});
type Pull = z.infer<typeof pullSchema>;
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
type Run = z.infer<typeof runSchema>;
const runsSchema = z.object({ workflow_runs: z.array(runSchema) });

/** Longer than this, stories are read again also when GitHub names no change. */
const OLDEST_MS = 60_000;
const newestSchema = z.array(z.object({ number: z.number(), updated_at: z.string() }));

/**
 * The same as `readStories`, for a page that asks every few seconds. The query for the stories
 * always counts for the limit of GitHub. So this first asks what costs nothing without a change: the
 * runs, and the issue or pull request that changed last.
 */
export function createStoryReader(api: Api, now = Date.now) {
  const last = new Map<string, { mark: string; at: number; stories: Story[] }>();
  return {
    async read(repo: string): Promise<Story[]> {
      const key = repo.toLowerCase();
      const [runs, newest] = await Promise.all([
        readRuns(api, repo),
        api
          .get(`repos/${repo}/issues?state=all&sort=updated&per_page=5`, newestSchema)
          .catch((error: unknown) => {
            if (error instanceof TooManyError) throw error;
            // Such as a repo without issues. Then the query below says what is wrong, if anything is.
          }),
      ]);
      const mark = JSON.stringify([runs, newest]);
      const old = last.get(key);
      if (newest && old && old.mark === mark && now() - old.at < OLDEST_MS) return old.stories;
      const at = now();
      const stories = await readStories(api, repo, runs);
      last.set(key, { mark, at, stories });
      return stories;
    },
    /** After a change, because the lists of GitHub can be some seconds late. */
    forget: () => last.clear(),
  };
}

/** The newest stories of a repo that have a label of Forge, with all that GitHub knows of them. */
export async function readStories(
  api: Api,
  repo: string,
  known?: Awaited<ReturnType<typeof readRuns>>,
): Promise<Story[]> {
  const [owner, name] = repo.split("/");
  const variables = { owner, name };
  const [issuesAnswer, runs] = await Promise.all([
    api.query(ISSUES, { ...variables, labels: STORY_LABELS }, issuesSchema),
    known ?? readRuns(api, repo),
  ]);
  const issues = inside(issuesAnswer, repo).issues.nodes;
  if (issues.length === 0) return [];
  const pulls = await readPulls(api, repo, issues, pullSchema);
  return issues
    .map((issue) => storyOf(issue, issues, pulls.get(issue.number) ?? [], runs))
    .filter(isShown);
}

/** The newest runs of Forge. */
export async function readRuns(api: Api, repo: string): Promise<Run[]> {
  const path = `repos/${repo}/actions/runs?event=issues&per_page=100`;
  return (await api.get(path, runsSchema)).workflow_runs.filter(isForge);
}

/** An open issue that somebody will build without Forge waits for no run, so it is not a story yet. */
export const isShown = ({ outside, state }: Story) => !outside || state !== "waiting";

const isTracked = ({ labels }: Issue) => labels.nodes.some(({ name }) => name === TRACKED_LABEL);

/**
 * The pull requests that Forge opened for each issue, the newest first. A tracked issue without one
 * has those that GitHub links to it, such as with "Closes #3", from any branch of the repo.
 */
export async function readPulls<P extends Pull>(
  api: Api,
  repo: string,
  issues: Issue[],
  schema: z.ZodType<P>,
  /** What to ask for besides the fields of `pullSchema`, of the pull request and of its comments. */
  more = "",
  moreOfComments = "",
): Promise<Map<number, P[]>> {
  const [owner, name] = repo.split("/");
  // The numbers come from GitHub and are checked above, so they are safe in a query.
  const pullQuery = `query ($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      ${issues
        .map(
          ({ number }) => `i${number}: pullRequests(
        first: 5, headRefName: "forge/issue-${number}", orderBy: { field: CREATED_AT, direction: DESC }
      ) { nodes { ${PULL} ${more} comments(first: 50) { ${moreOfComments} ${COMMENTS} } } }`,
        )
        .join("\n")}
    }
  }`;
  const pullsSchema = inRepository(z.record(z.string(), z.object({ nodes: z.array(schema) })));
  const found = inside(await api.query(pullQuery, { owner, name }, pullsSchema), repo);
  const pulls = new Map(
    issues.map(({ number }) => [
      number,
      (found[`i${number}`]?.nodes ?? []).filter((one) => !one.isCrossRepository),
    ]),
  );
  const outside = issues.filter((one) => isTracked(one) && !pulls.get(one.number)?.length);
  if (outside.length === 0) return pulls;

  const linkedQuery = `query ($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      ${outside
        .map(
          ({ number }) => `i${number}: issue(number: ${number}) {
        closedByPullRequestsReferences(first: 20, includeClosedPrs: true) {
          nodes { ${PULL} ${more} comments(first: 50) { ${moreOfComments} ${COMMENTS} } }
        }
      }`,
        )
        .join("\n")}
    }
  }`;
  const linkedSchema = inRepository(
    z.record(
      z.string(),
      z.object({ closedByPullRequestsReferences: z.object({ nodes: z.array(schema) }) }),
    ),
  );
  const linked = inside(await api.query(linkedQuery, { owner, name }, linkedSchema), repo);
  for (const { number, url } of outside) {
    // A pull request of another repo can close it too, and its number means nothing here.
    const here = url.replace(/issues\/\d+$/, "pull/");
    const own = (linked[`i${number}`]?.closedByPullRequestsReferences.nodes ?? [])
      .filter((one) => !one.isCrossRepository && one.url.startsWith(here))
      // The merged one says what became of the story, and else the newest.
      .sort((a, b) => +(b.state === "MERGED") - +(a.state === "MERGED") || b.number - a.number);
    pulls.set(number, own);
  }
  return pulls;
}

/** What is known of one issue. `issues` are all that a run can be for. */
export function storyOf(issue: Issue, issues: Issue[], own: Pull[], runs: Run[]): Story {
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
  const from = own[0];
  const pull: StoryPull | undefined = from && {
    number: from.number,
    url: from.url,
    state: from.state,
  };
  const proofBody = from && ofForge(from.comments).find((body) => readProof(body));
  const read = proofBody ? readProof(proofBody) : undefined;
  const proof = read && proofFor(read, from?.headRefOid);
  const failure = ofForge(issue.comments).findLast((body) => readFailure(body));
  const labels = issue.labels.nodes.map((label) => label.name);
  const moved = from ? movedIn(from.comments) : [];
  const state = storyState({ open: issue.state === "OPEN", labels, run, pull, proof, moved });
  const stopped = state === "stopped" ? failure : undefined;
  const url = run?.url ?? readRunUrl(stopped ?? proofBody ?? failure ?? "");
  const comments = [issue.comments, ...own.map((one) => one.comments)].flatMap(ofForge);
  const costs = mergeCosts(comments.flatMap(readCosts));
  const records = mergeRecords(comments.flatMap(readRecords));
  // When Forge worked on it too, its numbers count as always.
  const outside =
    isTracked(issue) && !labels.includes(READY_LABEL) && costs.length + records.length === 0;
  return {
    number: issue.number,
    title: issue.title,
    url: issue.url,
    kind: kindOf({ title: issue.title, labels }),
    state,
    pull,
    proof,
    ...(moved.length > 0 && { moved }),
    costs,
    records,
    ...(outside && { outside }),
    run: url ? { url } : undefined,
    reason: stopped && readFailure(stopped),
    ...(stopped && hasQuestions(stopped) && { asks: askedAbout(readFailure(stopped) ?? "") }),
  };
}

export function inside<T>(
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

const OWN = ["OWNER", "MEMBER", "COLLABORATOR"];
/** Where criteria went. A person of the repo says it, and no stranger. */
export const movedIn = ({ nodes }: Comments) =>
  nodes.flatMap(({ author, authorAssociation = "", body }) =>
    author?.__typename === "User" && OWN.includes(authorAssociation) ? readMoved(body) : [],
  );

/** People can copy a comment of Forge, but not its author. */
export const ofForge = ({ nodes }: Comments) =>
  nodes.flatMap(({ author, body }) =>
    author?.__typename === "Bot" && author.login === "github-actions" ? [body] : [],
  );
