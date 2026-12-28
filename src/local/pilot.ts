import type { ExecutionState } from "../core/execution.js";
import type { PilotRun } from "../core/pilot.js";
import type { Entry } from "./journal.js";

const WORKING: ExecutionState[] = ["implementing", "verifying", "reviewing"];

/** The runs of this computer in the form that those of CI have. */
export function localRuns(entries: Entry[], repos: string[], since: number): PilotRun[] {
  const wanted = new Set(repos.map((repo) => repo.toLowerCase()));
  return entries.flatMap(({ execution, records = [], publication }): PilotRun[] => {
    const { repository, issue, run, events } = execution;
    const last = events.at(-1);
    if (!wanted.has(repository.toLowerCase()) || !last || Date.parse(last.at) < since) return [];
    const attempts = Array.from({ length: execution.attempt }, (_, i) => i + 1);
    return attempts.flatMap((attempt): PilotRun[] => {
      const isLast = attempt === execution.attempt;
      const own = records.filter((one) => one.attempt === attempt);
      const start = isLast ? events.find(({ to }) => to === "implementing") : undefined;
      // Somebody stopped it before an agent worked.
      if (isLast && !start && own.length === 0) return [];
      // The number of a run is the time when a person asked for it.
      const queueMs = start && attempt === 1 ? Date.parse(start.at) - run : -1;
      return [
        {
          ...{ way: isLast && publication?.verification ? "hybrid" : "local", run, attempt },
          ...{ story: `${repository}#${issue}`, records: own },
          queueMs: queueMs < 0 ? null : queueMs,
          workMs: isLast ? workOf(events) : null,
        },
      ];
    });
  });
}

/** `null` when it works now, or when it stopped in the middle and nobody knows how long it worked. */
function workOf(events: Entry["execution"]["events"]): number | null {
  let sum = 0;
  for (const [i, { to, at }] of events.entries()) {
    if (!WORKING.includes(to)) continue;
    const next = events[i + 1];
    const isCut = to === "implementing" ? next?.to === "interrupted" : next?.to === "candidate";
    if (!next || isCut) return null;
    sum += Date.parse(next.at) - Date.parse(at);
  }
  return sum;
}
