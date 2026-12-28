import { z } from "zod";
import type { PilotRun } from "../core/pilot.js";
import { type Api, NoAccessError } from "./api.js";
import { readPast } from "./insights.js";

const time = z.string().nullish();
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      conclusion: z.string().nullable(),
      run_attempt: z.int().optional(),
      ...{ created_at: time, started_at: time, completed_at: time },
    }),
  ),
});
/** One request for each. Older ones have no times then, and the numbers say so. */
const MAX_TIMED = 100;
const AT_ONCE = 10;

/** The runs of Forge in CI for stories that changed since a time, from their comments. Only reads. */
export async function readCiRuns(api: Api, repos: string[], days: number, now: number) {
  const { stories, complete, problems } = await readPast(api, repos, days, now);
  const runs = stories.flatMap(
    ({ repo, number, costs, records }): (PilotRun & { repo: string })[] => {
      const attempts = new Map(
        [...costs, ...records].map(({ run, attempt }) => [`${run}/${attempt}`, { run, attempt }]),
      );
      return [...attempts.values()].map(({ run, attempt }) => ({
        free: costs.some(
          (one) => one.run === run && one.attempt === attempt && one.usd === 0 && one.whole,
        ),
        ...{
          way: "ci",
          repo,
          story: `${repo}#${number}`,
          run,
          attempt,
          queueMs: null,
          workMs: null,
        },
        records: records.filter((one) => one.run === run && one.attempt === attempt),
      }));
    },
  );
  runs.sort((a, b) => b.run - a.run || b.attempt - a.attempt);
  const timed: PilotRun[] = [];
  for (let from = 0; from < runs.length; from += AT_ONCE) {
    const part = runs.slice(from, from + AT_ONCE).map(async ({ repo, ...one }, i) => ({
      ...one,
      ...(from + i < MAX_TIMED && (await readTimes(api, repo, one))),
    }));
    timed.push(...(await Promise.all(part)));
  }
  return { runs: timed, complete, problems };
}

/** GitHub deletes old runs, and then nobody knows it any more. */
async function readTimes(api: Api, repo: string, { run, attempt }: PilotRun) {
  const path = `repos/${repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`;
  let jobs: z.infer<typeof jobsSchema>["jobs"];
  try {
    ({ jobs } = await api.get(path, jobsSchema));
  } catch (error) {
    if (error instanceof NoAccessError) return {};
    throw error;
  }
  // "Re-run failed jobs" lists the good ones of the attempt before, which took no time in this one.
  const own = jobs.filter(
    ({ conclusion, run_attempt = attempt }) => conclusion !== "skipped" && run_attempt === attempt,
  );
  const at = (name: "created_at" | "started_at" | "completed_at") =>
    own.map((job) => Date.parse(job[name] ?? ""));
  const start = Math.min(...at("started_at"));
  const known = (ms: number) => (Number.isFinite(ms) && ms >= 0 ? ms : null);
  return {
    queueMs: known(start - Math.min(...at("created_at"))),
    workMs: known(Math.max(...at("completed_at")) - start),
  };
}
