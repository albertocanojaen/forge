import { type Execution, type ExecutionState, stateOf as executionState } from "./execution.js";

/** What the page shows for each job of `.github/workflows/forge.yml`, in the order of the work. */
const JOBS = {
  build: "Prepare Forge",
  gate: "Check the story",
  implement: "Write the code",
  packages: "Prepare the changes",
  publish: "Update the pull request",
  verify: "Run the tests",
  review: "Review the work",
  judge: "Decide on another round",
  report: "Report the proof",
} as const;
type JobId = keyof typeof JOBS;
/** Every good run has these. The others depend on the settings and the results. */
const ALWAYS: readonly JobId[] = ["build", "gate", "implement", "publish", "verify", "report"];

export type StepState = "waiting" | "running" | "done" | "failed" | "cancelled";
export type RunStep = {
  /** The name of the job in the workflow, such as "implement2". */
  id: string;
  name: string;
  /** The agent works up to three times on a story. */
  round: number;
  state: StepState;
  url?: string | undefined;
  /** How long it took, or runs until now. */
  seconds?: number | undefined;
};

/** A job as GitHub lists it. */
export type RunJob = {
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  started_at: string | null;
  completed_at: string | null;
};

/** The steps of a run. GitHub lists a job only when it can start, so the others are added here. */
export function stepsOf(jobs: RunJob[], now: number): RunStep[] {
  const found = jobs.flatMap((job): RunStep[] => {
    // A repo calls the workflow, and then its own job comes first: "forge / gate".
    const id = job.name.split(" / ").at(-1) ?? "";
    const [, kind = "", round = "1"] = /^([a-z]+)([23]?)$/.exec(id) ?? [];
    if (!Object.hasOwn(JOBS, kind) || job.conclusion === "skipped") return [];
    const state = stateOf(job);
    const from = Date.parse(job.started_at ?? "");
    const to = state === "running" ? now : Date.parse(job.completed_at ?? "");
    const known = state !== "waiting" && Number.isFinite(to - from);
    return [
      {
        ...{ id, name: JOBS[kind as JobId], round: Number(round || 1), state },
        url: job.html_url ?? undefined,
        seconds: known ? Math.max(0, Math.round((to - from) / 1000)) : undefined,
      },
    ];
  });
  // After a problem only the report comes, and after the report nothing.
  const ended = found.some(
    ({ id, state }) => id === "report" || state === "failed" || state === "cancelled",
  );
  const missing = ALWAYS.filter(
    (id) =>
      (!ended || id === "report") && !jobs.some(({ name }) => name.split(" / ").at(-1) === id),
  ).map((id): RunStep => ({ id, name: JOBS[id], round: 1, state: "waiting" }));
  const order = Object.keys(JOBS);
  // The report is after all rounds.
  const place = ({ id, round }: RunStep) =>
    id === "report" ? 100 : round * 10 + order.indexOf(id.replace(/\d$/, ""));
  return [...found, ...missing].sort((a, b) => place(a) - place(b));
}

function stateOf({ status, conclusion }: RunJob): StepState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "waiting";
  if (conclusion === "success") return "done";
  return conclusion === "cancelled" ? "cancelled" : "failed";
}

const STAGES: Partial<Record<ExecutionState, string>> = {
  ...{ queued: "Wait for the service", implementing: JOBS.implement, verifying: JOBS.verify },
  ...{ reviewing: JOBS.review, publishing: "Open the pull request" },
};
const ENDS: Partial<Record<ExecutionState, StepState>> = {
  ...{ interrupted: "failed", failed: "failed", cancelled: "cancelled" },
};

/** The same for a run of this computer, from what its record says. `run` is the time of its start. */
export function localSteps(
  execution: Pick<Execution, "run" | "events">,
  input: {
    now: number;
    /** `forge.yml` asks for a second agent. */
    isReviewed: boolean;
    /** The process that worked on it is gone. */
    isLeft: boolean;
  },
): RunStep[] {
  const { now, isReviewed, isLeft } = input;
  const events = [
    { to: "queued" as ExecutionState, at: new Date(execution.run).toISOString() },
    ...execution.events,
  ];
  let round = 0;
  const steps = events.flatMap(({ to, at }, i): RunStep[] => {
    const name = STAGES[to];
    if (!name) return [];
    if (to === "implementing") round++;
    const next = events[i + 1];
    // Tests that could not run leave the patch as it was.
    const isBack = to === "verifying" && next?.to === "candidate";
    const state = next ? (isBack ? "failed" : (ENDS[next.to] ?? "done")) : undefined;
    const seconds = Math.round(((next ? Date.parse(next.at) : now) - Date.parse(at)) / 1000);
    return [
      {
        ...{ id: `${to}${i}`, name, round: Math.max(1, round) },
        state: state ?? (isLeft ? "failed" : "running"),
        seconds: Math.max(0, seconds),
      },
    ];
  });
  const state = executionState(execution);
  const comes = (to: "implementing" | "verifying" | "reviewing"): RunStep => ({
    ...{ id: to, name: STAGES[to] ?? "", round: Math.max(1, round), state: "waiting" },
  });
  if (isLeft) return steps;
  if (state === "queued") steps.push(comes("implementing"));
  if (state === "queued" || state === "implementing") steps.push(comes("verifying"));
  if (isReviewed && ["queued", "implementing", "verifying"].includes(state)) {
    steps.push(comes("reviewing"));
  }
  return steps;
}
