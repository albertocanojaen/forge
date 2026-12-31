import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { lineDiff } from "../core/init.js";
import { keepMessages, messagesIn } from "../core/messages.js";
import { blockersIn, issueBody, keyIn, MAX_REFINED, type Plan } from "../core/plan.js";
import type { Runner } from "../core/runner.js";
import { WorkItemError } from "../core/work-item.js";
import type { Api } from "./api.js";
import { createStories, type PlanResult, type PlanReview, reviewPlan } from "./plan.js";
import { digestOf } from "./starter.js";

const issueSchema = z.object({
  state: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  pull_request: z.unknown().optional(),
});

/** An issue that a person makes better or splits. Untrusted, because anybody may have written it. */
export type OldIssue = { number: number; title: string; body: string };

export type RefineReview = PlanReview & {
  /** Only when the plan has one story, which can take the place of the old text. */
  replaces?: { number: number; title: string; diff: string; digest: string };
};

export async function readIssue(api: Api, repo: string, number: number): Promise<OldIssue> {
  const issue = await api.get(`repos/${repo}/issues/${number}`, issueSchema);
  if (issue.state !== "open" || issue.pull_request) {
    throw new ExplainedError(`#${number} is not an open issue any more. Choose another one.`);
  }
  return { number, title: issue.title, body: issue.body ?? "" };
}

/** What the plan would do with the issue. Only reads. */
export async function reviewRefined(
  api: Api,
  repo: string,
  plan: Plan,
  number: number,
): Promise<RefineReview> {
  const old = await readIssue(api, repo, number);
  const [only, ...others] = checked(plan, old).stories;
  if (!only || others.length > 0) return reviewPlan(api, repo, plan, { partOf: number });
  const next = replacement(plan, old);
  const story = { key: only.key, title: next.title, text: next.body, needs: [] };
  const textOf = ({ title, body }: { title: string; body: string }) =>
    `${title}\n\n${body.replace(/\r\n?/g, "\n").trimEnd()}\n`;
  return {
    brief: plan.brief,
    stories: [story],
    replaces: {
      number,
      title: old.title,
      diff: lineDiff(textOf(old), textOf(next)),
      digest: digestOf(old.title, old.body),
    },
  };
}

/** Creates the chosen stories. Each one links to the issue, and GitHub shows them there too. */
export async function createRefined(
  api: Api,
  repo: string,
  plan: Plan,
  keys: string[],
  number: number,
  runners?: Record<string, Runner>,
): Promise<PlanResult> {
  checked(plan, await readIssue(api, repo, number));
  return createStories(api, repo, plan, keys, { partOf: number, runners });
}

/** Writes the one story over the old text, but only over the text that the person saw. */
export async function replaceIssue(
  api: Api,
  repo: string,
  plan: Plan,
  { number, digest }: { number: number; digest: string },
): Promise<void> {
  const old = await readIssue(api, repo, number);
  if (digestOf(old.title, old.body) !== digest) {
    throw new ExplainedError(`#${number} changed after you read it. Check the plan again.`);
  }
  if (plan.stories.length !== 1) {
    throw new ExplainedError("Only a plan with one story can replace an issue.");
  }
  await api.patch(`repos/${repo}/issues/${number}`, z.unknown(), replacement(plan, old));
}

function checked(plan: Plan, old: OldIssue): Plan {
  const { stories } = plan;
  if (stories.length > MAX_REFINED) {
    throw new ExplainedError(
      `The plan has ${stories.length} stories, and one issue gives at most ${MAX_REFINED}. Ask your agent for fewer, or plan a sprint.`,
    );
  }
  if (plan.spec) {
    throw new ExplainedError('One issue needs no spec. Leave out "spec" and "part".');
  }
  const key = keyIn(old.body);
  if (stories.length > 1 && stories.some((story) => story.key === key)) {
    throw new ExplainedError(
      `#${old.number} has the key "${key}" already. Give that story another key.`,
    );
  }
  return plan;
}

/** Keeps what the format of a plan does not have: its key, what blocks it and what it is a part of. */
function replacement({ stories: [story] }: Plan, old: OldIssue): { title: string; body: string } {
  if (!story) throw new ExplainedError("The plan has no story.");
  const [, partOf] = /^## Part of\s+- #(\d+)/m.exec(old.body) ?? [];
  const kept = { ...story, key: keyIn(old.body) ?? story.key, needs: blockersIn(old.body) };
  const { title } = story;
  const body = issueBody(kept, new Map(), partOf ? { partOf: Number(partOf) } : {});
  try {
    return { title, body: keepMessages({ title, body }, messagesIn(old.body)) };
  } catch (error) {
    if (error instanceof WorkItemError) throw new ExplainedError(error.message);
    throw error;
  }
}
