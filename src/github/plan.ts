import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { issueBody, keyIn, type Plan } from "../core/plan.js";
import type { Api } from "./api.js";

const issueSchema = z.object({ number: z.int().positive(), html_url: z.url() });
const issuesSchema = z.array(issueSchema.extend({ body: z.string().nullable() }));
const PAGE = 100;
const MAX_PAGES = 20;

export type MadeIssue = { number: number; url: string };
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
export async function reviewPlan(api: Api, repo: string, plan: Plan): Promise<PlanReview> {
  const made = await findMade(api, repo);
  const numbers = numbersOf(made);
  return {
    brief: plan.brief,
    stories: plan.stories.map((story) => ({
      key: story.key,
      title: story.title,
      text: issueBody(story, numbers),
      needs: story.needs,
      issue: made.get(story.key),
    })),
  };
}

/** Creates the chosen stories in the order of the plan, and stops at the first problem. */
export async function createStories(
  api: Api,
  repo: string,
  plan: Plan,
  keys: string[],
): Promise<PlanResult> {
  const made = await findMade(api, repo);
  const chosen = plan.stories.filter(({ key }) => keys.includes(key) && !made.has(key));
  // Before the first issue, so a wrong choice creates nothing.
  for (const { key, needs } of chosen) {
    const missing = needs.find((need) => !made.has(need) && !keys.includes(need));
    if (missing) {
      throw new ExplainedError(`${key} needs ${missing}. Choose ${missing} too and try again.`);
    }
  }
  const created: PlanResult["created"] = [];
  for (const story of chosen) {
    try {
      const body = issueBody(story, numbersOf(made));
      const answer = await api.post(`repos/${repo}/issues`, issueSchema, {
        title: story.title,
        body,
      });
      const issue = { number: answer.number, url: answer.html_url };
      made.set(story.key, issue);
      created.push({ key: story.key, ...issue });
    } catch (error) {
      if (!(error instanceof ExplainedError)) throw error;
      return { created, error: `${story.key} was not created. ${error.message}` };
    }
  }
  return { created };
}

const numbersOf = (made: ReadonlyMap<string, MadeIssue>) =>
  new Map([...made].map(([key, { number }]) => [key, number]));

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
