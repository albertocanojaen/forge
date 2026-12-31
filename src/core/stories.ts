import type { RunCost } from "./cost.js";
import type { CriterionResult } from "./criteria.js";
import { BLOCKED_LABEL } from "./failure.js";
import type { Moved } from "./follow-up.js";
import type { Kind } from "./kind.js";
import type { RunRecord } from "./run-record.js";

/** Shows and counts a story that somebody builds without Forge. It never starts a run. */
export const TRACKED_LABEL = "forge:tracked";

export type StoryState =
  /** The label is there, but no run is known. */
  | "waiting"
  | "running"
  /** The run ended without a pull request that can be judged. */
  | "stopped"
  /** There is a pull request, but not every criterion is proven, or something else failed. */
  | "check"
  /** Every criterion is proven and nothing else failed, so a person can review it. */
  | "review"
  | "merged"
  | "closed";

/** What the proof on the pull request says. */
export type StoryProof = {
  criteria: CriterionResult[];
  /** Such as "0 failed, 4 passed, 0 skipped". */
  tests: string;
  /** As Forge wrote them, such as "about $0.42", because an unknown cost is not 0. */
  cost: string;
  /** The same for the AI review, when there was one. */
  reviewCost?: string | undefined;
  duration: string;
  /** The commands of `app.checks` that did not go well. The tests say nothing about them. */
  openChecks?: string[] | undefined;
  /** What the agent said at the end. Nobody checked it. */
  answer?: string | undefined;
  /** The commit that was tested. A run on a computer names none here. */
  commit?: string | undefined;
  /** The pull request has a newer commit, which this proof does not know. */
  old?: boolean | undefined;
};

export type StoryRun = { url: string; active: boolean; good: boolean };

export type StoryPull = {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
};

export type Story = {
  number: number;
  title: string;
  url: string;
  kind: Kind;
  state: StoryState;
  pull?: StoryPull | undefined;
  run?: { url: string } | undefined;
  proof?: StoryProof | undefined;
  /** The criteria that another story does now. */
  moved?: Moved[] | undefined;
  /** What each run of it cost, also those that failed. */
  costs: RunCost[];
  /** What each agent of those runs did. Runs from before Forge wrote this down have none. */
  records: RunRecord[];
  /** Why the last run stopped. */
  reason?: string | undefined;
  /** The criteria that `reason` asks about, when the agent has questions. */
  asks?: string[] | undefined;
  /** Somebody built it without Forge, so nobody knows what it cost. */
  outside?: boolean | undefined;
};

/** The proof, with a mark when it is not for the newest commit of its pull request. */
export const proofFor = (proof: StoryProof, newest: string | undefined): StoryProof =>
  proof.commit && newest && proof.commit !== newest ? { ...proof, old: true } : proof;

/** What no test proves and no other story does. Only a person can say yes to a merge without it. */
export const openOf = ({ criteria }: Pick<StoryProof, "criteria">, moved: Moved[] = []) =>
  criteria.flatMap(({ id, status }) =>
    status === "proven" || moved.some((one) => one.id === id) ? [] : [{ id, status }],
  );

export function storyState(facts: {
  open: boolean;
  labels: string[];
  run?: StoryRun | undefined;
  pull?: StoryPull | undefined;
  proof?: StoryProof | undefined;
  moved?: Moved[] | undefined;
}): StoryState {
  const { open, labels, run, pull, proof, moved } = facts;
  if (run?.active) return "running";
  if (pull?.state === "MERGED") return "merged";
  if (!open) return "closed";
  if (labels.includes(BLOCKED_LABEL) || (run && !run.good)) return "stopped";
  if (pull?.state === "CLOSED") return "closed";
  if (!pull) return "waiting";
  // A test without the id of a criterion can fail too.
  const proven =
    proof?.tests.startsWith("0 failed,") &&
    !proof.openChecks?.length &&
    proof.criteria.length > 0 &&
    openOf(proof, moved).length === 0;
  return proven ? "review" : "check";
}
