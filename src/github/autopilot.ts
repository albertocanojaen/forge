import { z } from "zod";
import { type Autopilot, dayBefore, failedTwice, spentIn } from "../core/autopilot.js";
import { CREDITS_PER_USD } from "../core/cost.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { CAN_WRITE, READY_LABEL } from "../core/gate.js";
import { runnerIn } from "../core/runner.js";
import { TRACKED_LABEL } from "../core/stories.js";
import { type Api, NoAccessError } from "./api.js";
import { openBlockers } from "./blockers.js";
import { readBudget, type SpentHere } from "./budget.js";
import { readRunsAfter, withCosts } from "./paid-runs.js";
import { digestOf, type Group, judge, readRun } from "./starter.js";
import { readStories } from "./stories.js";
import { limitOf, whyNotAlone } from "./suggest.js";

/** A story that a run can start on, with the text that was judged. */
export type NextStory = { number: number; title: string; digest: string };
export type Unapproved = NextStory & { url: string; author: string; text: string };
export type Decision = {
  next?: NextStory;
  /** Why nothing starts, for a person. */
  why?: string;
  /** Two failed runs in a row. It stays so until a person starts it again. */
  stopped?: boolean;
  /** Stories that wait until a person with write access has read them. */
  unapproved: Unapproved[];
};

const issuesSchema = z.array(
  z.object({
    number: z.int().positive(),
    title: z.string(),
    body: z.string().nullable(),
    html_url: z.url(),
    user: z.object({ login: z.string() }).nullable(),
    labels: z.array(z.object({ name: z.string() })),
    pull_request: z.unknown().optional(),
  }),
);
type Issue = z.infer<typeof issuesSchema>[number];
const pullsSchema = z.array(
  z.object({
    head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  }),
);
const milestonesSchema = z.array(z.object({ number: z.int().positive(), title: z.string() }));
const PAGE = 100;

/**
 * The next story that the service may start, or why there is none. Only reads, so the page can show
 * it too. What GitHub does not say clearly counts as a no.
 */
export async function decide(
  api: Api,
  { repo, goal, max_per_day, max_open_pulls, since, stopped, approved }: Autopilot,
  now: number,
  group: Group,
  spentHere?: SpentHere,
): Promise<Decision> {
  const no = (why: string, more: Partial<Decision> = {}) => ({ why, unapproved: [], ...more });
  const FAILED =
    "Two runs failed one after the other. Look at them, correct the stories, and start it again.";
  if (stopped) return no(FAILED, { stopped });

  const [{ config }, stories, runs, pulls] = await Promise.all([
    readRun(api, repo),
    readStories(api, repo),
    readRunsAfter(api, repo, Math.min(dayBefore(now), Date.parse(since))),
    api.get(`repos/${repo}/pulls?state=open&per_page=${PAGE}`, pullsSchema),
  ]);
  const limit = limitOf(config);
  if ("steps" in limit || "tokens" in limit) {
    return no(
      `${"steps" in limit ? "OpenCode" : "Codex"} has no limit in dollars, so Forge cannot keep to your limit for a day. Start its stories by hand, or choose another agent in the Settings.`,
    );
  }
  const inDollars = "usd" in limit;
  const costs = stories.flatMap((story) => story.costs);
  const records = stories.flatMap((story) => story.records);
  const all = withCosts(runs, costs, records);
  if (failedTwice(all, since)) return no(FAILED, { stopped: true });

  // Before the limits, so that a person sees what waits for them in any case.
  const found = await readGoal(api, repo, goal);
  const unapproved: Unapproved[] = [];
  const trusted: Issue[] = [];
  const allowed = new Map<string, Promise<boolean>>();
  for (const issue of found) {
    const { number, title, body, html_url: url, user } = issue;
    const text = body ?? "";
    const digest = digestOf(title, text);
    const login = user?.login ?? "";
    if (!allowed.has(login)) allowed.set(login, canWrite(api, repo, login));
    const isApproved = approved.some((one) => one.number === number && one.digest === digest);
    if (isApproved || (await allowed.get(login))) trusted.push(issue);
    else unapproved.push({ number, title, digest, url, author: login || "nobody", text });
  }
  const wait = (why: string) => no(why, { unapproved });

  const busy = stories.filter(({ state }) => state === "running" || state === "waiting");
  if (busy.length > 0 || all.some(({ ended }) => !ended)) {
    const names = busy.map(({ number }) => `#${number}`).join(", ");
    return wait(`A run is going on${names && ` for ${names}`}. The next story waits for its end.`);
  }
  const branches = pulls.flatMap(({ head }) =>
    head.repo?.full_name.toLowerCase() === repo.toLowerCase() && /^forge\/issue-\d+$/.test(head.ref)
      ? [head.ref]
      : [],
  );
  if (branches.length >= max_open_pulls || pulls.length === PAGE) {
    return wait(
      `${branches.length} pull requests of Forge are open, and the limit is ${max_open_pulls}. Merge or close one.`,
    );
  }
  // It can be the money of other repos too, so it counts before the limit for a day.
  const budget = await readBudget(api, group, now, spentHere);
  if (budget?.state === "spent") {
    return wait(
      `The budget of ${budget.group} for this month is spent: ${budget.spent} of ${budget.limit}. Raise it in the group, or start stories by hand.`,
    );
  }
  const rate = inDollars ? 1 : CREDITS_PER_USD;
  const full = inDollars ? limit.usd : limit.credits;
  const money = (amount: number) =>
    inDollars ? `$${amount.toFixed(2)}` : `${Math.ceil(amount - 0.001)} credits`;
  const spent = spentIn(all, full / rate, now) * rate;
  // One cent of rounding must not stop a day that fits exactly.
  if (spent + full > max_per_day + 0.001) {
    return wait(
      `The runs of the last 24 hours count as ${money(spent)}, and the next one can cost ${money(full)}. Together that is more than your limit of ${money(max_per_day)} for a day.`,
    );
  }

  const byHand: string[] = [];
  const ready = trusted.filter(({ number, title, body, labels }) => {
    const names = labels.map(({ name }) => name);
    if ([READY_LABEL, BLOCKED_LABEL, TRACKED_LABEL].some((one) => names.includes(one)))
      return false;
    if (branches.includes(`forge/issue-${number}`) || judge(title, body ?? "").problem)
      return false;
    const why = whyNotAlone(runnerIn(names), config);
    if (why) byHand.push(`#${number} waits for you: ${why}.`);
    return !why;
  });
  const open = await openBlockers(
    api,
    repo,
    ready.map(({ body }) => body ?? ""),
  );
  const first = ready.find((_, i) => open[i]?.length === 0);
  if (first) {
    const { number, title, body } = first;
    return { next: { number, title, digest: digestOf(title, body ?? "") }, unapproved };
  }
  return wait(
    ready.length > 0
      ? `Every story that is left in ${goal} waits for another one (${ready.length}).`
      : [`No story in ${goal} is ready to start.`, ...byHand.slice(0, 3)].join(" "),
  );
}

/** The open issues of a milestone, the oldest first. A plan creates them in its order. */
async function readGoal(api: Api, repo: string, goal: string): Promise<Issue[]> {
  const milestones = await api.get(
    `repos/${repo}/milestones?state=all&per_page=${PAGE}`,
    milestonesSchema,
  );
  const same = milestones.find(({ title }) => title.toLowerCase() === goal.toLowerCase());
  if (!same) {
    throw new ExplainedError(`${repo} has no milestone "${goal}" any more. Choose another goal.`);
  }
  const issues = await api.get(
    `repos/${repo}/issues?milestone=${same.number}&state=open&sort=created&direction=asc&per_page=${PAGE}`,
    issuesSchema,
  );
  return issues.filter((one) => !one.pull_request).sort((a, b) => a.number - b.number);
}

/** GitHub reports "maintain" as "write". Every other answer is a no. */
export async function canWrite(api: Api, repo: string, login: string): Promise<boolean> {
  const path = `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`;
  try {
    const { permission } = await api.get(path, z.object({ permission: z.string() }));
    return CAN_WRITE.includes(permission);
  } catch (error) {
    if (error instanceof NoAccessError) return false;
    throw error;
  }
}
