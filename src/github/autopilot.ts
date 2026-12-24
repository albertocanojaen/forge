import { z } from "zod";
import {
  type Autopilot,
  type AutopilotRun,
  dayBefore,
  dollarsIn,
  failedTwice,
  spentIn,
} from "../core/autopilot.js";
import { BLOCKED_LABEL, ExplainedError } from "../core/failure.js";
import { CAN_WRITE, READY_LABEL } from "../core/gate.js";
import { blockersIn } from "../core/plan.js";
import { type Api, NoAccessError } from "./api.js";
import { digestOf, judge, readLimit } from "./starter.js";
import { isForge, readStories, runSchema } from "./stories.js";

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
const runsSchema = z.object({
  workflow_runs: z.array(
    runSchema.extend({ run_attempt: z.int().positive(), run_started_at: z.string() }),
  ),
});
const milestonesSchema = z.array(z.object({ number: z.int().positive(), title: z.string() }));
const PAGE = 100;
const MAX_PAGES = 10;

/**
 * The next story that the service may start, or why there is none. Only reads, so the page can show
 * it too. What GitHub does not say clearly counts as a no.
 */
export async function decide(
  api: Api,
  { repo, goal, max_per_day, max_open_pulls, since, stopped, approved }: Autopilot,
  now: number,
): Promise<Decision> {
  const no = (why: string, more: Partial<Decision> = {}) => ({ why, unapproved: [], ...more });
  const FAILED =
    "Two runs failed one after the other. Look at them, correct the stories, and start it again.";
  if (stopped) return no(FAILED, { stopped });

  const [limit, stories, runs, pulls] = await Promise.all([
    readLimit(api, repo),
    readStories(api, repo),
    readRuns(api, repo, Math.min(dayBefore(now), Date.parse(since))),
    api.get(`repos/${repo}/pulls?state=open&per_page=${PAGE}`, pullsSchema),
  ]);
  if ("steps" in limit) {
    return no(
      "OpenCode has no limit in dollars, so Forge cannot keep to your limit for a day. Start its stories by hand, or choose another agent in the Settings.",
    );
  }
  const inDollars = "usd" in limit;
  const costs = new Map(
    stories.flatMap(({ proof, proofRun }) => {
      if (!proof || !inDollars) return [];
      const [work, review] = [proof.cost, proof.reviewCost ?? "about $0"].map(dollarsIn);
      // When one of them is unknown, the run counts as its full limit.
      const cost = work === undefined || review === undefined ? undefined : work + review;
      return proofRun && cost !== undefined ? [[proofRun, cost] as const] : [];
    }),
  );
  const all = runs.map(
    (run): AutopilotRun => ({
      startedAt: run.run_started_at,
      attempts: run.run_attempt,
      ended: run.status === "completed",
      good: run.conclusion === "success",
      cost: costs.get(run.html_url),
    }),
  );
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
  const full = inDollars ? limit.usd : limit.credits;
  const money = (amount: number) => (inDollars ? `$${amount.toFixed(2)}` : `${amount} credits`);
  const spent = spentIn(all, full, now);
  // One cent of rounding must not stop a day that fits exactly.
  if (spent + full > max_per_day + 0.001) {
    return wait(
      `The runs of the last 24 hours count as ${money(spent)}, and the next one can cost ${money(full)}. Together that is more than your limit of ${money(max_per_day)} for a day.`,
    );
  }

  let blocked = 0;
  for (const { number, title, body, labels } of trusted) {
    const names = labels.map(({ name }) => name);
    if (names.includes(READY_LABEL) || names.includes(BLOCKED_LABEL)) continue;
    if (branches.includes(`forge/issue-${number}`)) continue;
    if (judge(title, body ?? "").problem) continue;
    const open = await Promise.all(blockersIn(body ?? "").map((one) => isOpen(api, repo, one)));
    if (open.includes(true)) blocked += 1;
    else return { next: { number, title, digest: digestOf(title, body ?? "") }, unapproved };
  }
  return wait(
    blocked > 0
      ? `Every story that is left in ${goal} waits for another one (${blocked}).`
      : `No story in ${goal} is ready to start.`,
  );
}

/** The runs of Forge that began after a time. Rejects when there are too many to count. */
async function readRuns(api: Api, repo: string, after: number) {
  const all: z.infer<typeof runsSchema>["workflow_runs"] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = `repos/${repo}/actions/runs?event=issues&per_page=${PAGE}&page=${page}`;
    const { workflow_runs: runs } = await api.get(path, runsSchema);
    all.push(...runs);
    const last = runs.at(-1);
    if (runs.length < PAGE || !last || Date.parse(last.created_at) < after) {
      return all.filter(isForge);
    }
  }
  throw new ExplainedError(
    "There are too many runs to count what they cost, so nothing starts by itself. Start it again to count from now, or start stories by hand.",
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

const mergedSchema = z.array(z.object({ merged_at: z.string().nullable() }));

/** If a story still has to be done. One that is merged is done, also before its issue is closed. */
async function isOpen(api: Api, repo: string, link: string): Promise<boolean> {
  const [other, number] = link.split("#");
  const place = other || repo;
  try {
    const { state } = await api.get(
      `repos/${place}/issues/${number}`,
      z.object({ state: z.string() }),
    );
    if (state === "closed") return false;
    const head = encodeURIComponent(`${place.split("/")[0]}:forge/issue-${number}`);
    const pulls = await api.get(`repos/${place}/pulls?state=closed&head=${head}`, mergedSchema);
    return !pulls.some(({ merged_at }) => merged_at !== null);
  } catch (error) {
    if (error instanceof NoAccessError) return true;
    throw error;
  }
}
