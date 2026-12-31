import { z } from "zod";
import type { AutopilotRun } from "../core/autopilot.js";
import type { RunCost } from "../core/cost.js";
import { ExplainedError } from "../core/failure.js";
import type { RunRecord } from "../core/run-record.js";
import type { Api } from "./api.js";
import { isForge, runSchema } from "./stories.js";

const runsSchema = z.object({
  workflow_runs: z.array(
    runSchema.extend({ run_attempt: z.int().positive(), run_started_at: z.string() }),
  ),
});
type Run = z.infer<typeof runsSchema>["workflow_runs"][number];
const PAGE = 100;
const MAX_PAGES = 10;

/** The runs of Forge that began after a time. Rejects when there are too many to count. */
export async function readRunsAfter(api: Api, repo: string, after: number) {
  const all: Run[] = [];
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

/** The runs with what their attempts said that they cost, and if the newest one asked something. */
export const withCosts = (
  runs: Run[],
  costs: RunCost[],
  records: RunRecord[] = [],
): AutopilotRun[] =>
  runs.map((run) => ({
    startedAt: run.run_started_at,
    attempts: run.run_attempt,
    ended: run.status === "completed",
    good: run.conclusion === "success",
    asked: records.some(
      ({ run: id, attempt, status }) =>
        status === "asked" &&
        attempt === run.run_attempt &&
        run.html_url.endsWith(`/actions/runs/${id}`),
    ),
    costs: costs.filter((cost) => run.html_url.endsWith(`/actions/runs/${cost.run}`)),
  }));
