import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { issueBody, keyIn, type Plan, type PlanStory } from "../core/plan.js";
import type { Api } from "./api.js";

const issueSchema = z.object({ number: z.int().positive(), html_url: z.url() });
const issuesSchema = z.array(issueSchema.extend({ body: z.string().nullable() }));
const PAGE = 100;
const MAX_PAGES = 20;

export type MadeIssue = { number: number; url: string };
type Made = Map<string, MadeIssue & { repo: string }>;
/** Where the issue of a story goes. */
type RepoOf = (story: PlanStory) => string;
export type ReviewedStory = {
  key: string;
  title: string;
  /** The text of the issue. Untrusted, because an agent wrote it. */
  text: string;
  needs: string[];
  /** The issue that an earlier try made. */
  issue?: MadeIssue | undefined;
};
export type PlanReview = { brief: string; stories: ReviewedStory[] };
export type PlanResult = {
  created: ({ key: string } & MadeIssue)[];
  /** Why the others were not created. */
  error?: string;
};

/** What a plan would create in a repo. Only reads. */
export async function reviewPlan(
  api: Api,
  repo: string,
  plan: Plan,
  partOf?: number,
): Promise<PlanReview> {
  const made = await findAll(api, plan, () => repo);
  const links = linksFrom(made, repo);
  return {
    brief: plan.brief,
    stories: plan.stories.map((story) => ({
      key: story.key,
      title: story.title,
      text: issueBody(story, links, partOf),
      needs: story.needs,
      issue: issueOf(made.get(story.key)),
    })),
  };
}

/** Creates the chosen stories in the order of the plan, and stops at the first problem. */
export async function createStories(
  api: Api,
  target: string | RepoOf,
  plan: Plan,
  keys: string[],
  /** The issue that the stories are made from. */
  partOf?: number,
): Promise<PlanResult> {
  const repoOf = typeof target === "string" ? () => target : target;
  const made = await findAll(api, plan, repoOf);
  const chosen = plan.stories.filter(({ key }) => keys.includes(key) && !made.has(key));
  // Before the first issue, so a wrong choice creates nothing.
  for (const { key, needs } of chosen) {
    const missing = needs.find((need) => !made.has(need) && !keys.includes(need));
    if (missing) {
      throw new ExplainedError(`${key} needs ${missing}. Choose ${missing} too and try again.`);
    }
  }
  const created: PlanResult["created"] = [];
  const milestones = new Map<string, number>();
  const milestoneOf = async (repo: string) => {
    if (!plan.sprint) return {};
    const number = milestones.get(repo) ?? (await openMilestone(api, repo, plan.sprint));
    milestones.set(repo, number);
    return { milestone: number };
  };
  for (const story of chosen) {
    try {
      const repo = repoOf(story);
      const body = issueBody(story, linksFrom(made, repo), partOf);
      const answer = await api.post(`repos/${repo}/issues`, issueSchema, {
        title: story.title,
        body,
        ...(await milestoneOf(repo)),
      });
      const issue = { number: answer.number, url: answer.html_url };
      made.set(story.key, { ...issue, repo });
      created.push({ key: story.key, ...issue });
    } catch (error) {
      if (!(error instanceof ExplainedError)) throw error;
      return { created, error: `${story.key} was not created. ${error.message}` };
    }
  }
  return { created };
}

const milestoneSchema = z.object({
  number: z.int().positive(),
  title: z.string(),
  open_issues: z.int().default(0),
  closed_issues: z.int().default(0),
});
const readMilestones = (api: Api, repo: string) =>
  api.get(`repos/${repo}/milestones?state=all&per_page=100`, z.array(milestoneSchema));
const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The milestone of a sprint, which is made when it is not there. */
async function openMilestone(
  api: Api,
  repo: string,
  { name, goal }: NonNullable<Plan["sprint"]>,
): Promise<number> {
  const found = (await readMilestones(api, repo)).find(({ title }) => isSame(title, name));
  if (found) return found.number;
  const input = { title: name, description: goal };
  return (await api.post(`repos/${repo}/milestones`, milestoneSchema, input)).number;
}

export type Progress = { done: number; all: number };
/** How far each sprint is, by its name in small letters. */
export async function readProgress(api: Api, repo: string): Promise<Map<string, Progress>> {
  const found = await readMilestones(api, repo);
  return new Map(
    found.map(({ title, open_issues: open, closed_issues: done }) => [
      title.toLowerCase(),
      { done, all: open + done },
    ]),
  );
}

const issueOf = (made: (MadeIssue & { repo: string }) | undefined) =>
  made && { number: made.number, url: made.url };

/** How an issue of `repo` names the others. */
const linksFrom = (made: Made, repo: string) =>
  new Map(
    [...made].map(([key, one]) => [key, `${one.repo === repo ? "" : one.repo}#${one.number}`]),
  );

async function findAll(api: Api, plan: Plan, repoOf: RepoOf): Promise<Made> {
  const all: Made = new Map();
  for (const repo of new Set(plan.stories.map(repoOf))) {
    const found = await findMade(api, repo);
    for (const story of plan.stories) {
      const issue = found.get(story.key);
      if (issue && repoOf(story) === repo) all.set(story.key, { ...issue, repo });
    }
  }
  return all;
}

/** The issues that were made from a plan, by the key of their story. The newest one counts. */
async function findMade(api: Api, repo: string): Promise<Map<string, MadeIssue>> {
  const made = new Map<string, MadeIssue>();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = `repos/${repo}/issues?state=all&per_page=${PAGE}&page=${page}`;
    const issues = await api.get(path, issuesSchema);
    for (const { number, html_url: url, body } of issues) {
      const key = keyIn(body ?? "");
      if (key && !made.has(key)) made.set(key, { number, url });
    }
    if (issues.length < PAGE) return made;
  }
  throw new ExplainedError(
    `${repo} has more than ${PAGE * MAX_PAGES} issues, so Forge cannot see which stories are there already. Create these by hand.`,
  );
}
