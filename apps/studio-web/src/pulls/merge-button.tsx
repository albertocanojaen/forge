import { useState } from "react";
import { Button } from "../components/button.js";
import { Out } from "../components/parts.js";
import { BUTTONS, type Row, type useMergeActions } from "./merges.js";

type Props = {
  pull: Row;
  actions: ReturnType<typeof useMergeActions>;
  variant?: "main" | "plain";
  /** Says where it goes, when nothing around it does. */
  target?: string;
};

const WHY = { failed: "failed", no_proof: "no test", proven: "proven" } as const;

/** What a person has to say yes to before the merge. */
function doubtsOf({ checks, open = [], oldProof }: Row): string[] {
  const list = open.map(({ id, status }) => `${id} (${WHY[status]})`).join(", ");
  return [
    ...(checks === "none" ? ["Nothing has tested this change."] : []),
    ...(list ? [`Not every criterion is proven: ${list}.`] : []),
    ...(list && oldProof ? ["That proof is for an earlier commit."] : []),
  ];
}

/** Merges with the one right method. Without checks or proof, it asks once more. */
export function MergeButton({ pull, actions: { busy, merge }, variant, target = "" }: Props) {
  // Of one commit and its doubts, because a person says yes to what they saw.
  const [asked, setAsked] = useState<string>();
  if (!("method" in pull.route) || pull.blocker) return null;
  const name = BUTTONS[pull.route.method];
  const off = busy !== undefined;
  if (busy === pull.number) return <Button busy>Merging</Button>;
  const doubts = doubtsOf(pull);
  const seen = [pull.sha, ...doubts].join(" ");
  if (doubts.length === 0) {
    return (
      <Button variant={variant} disabled={off} onClick={() => merge(pull)}>
        {name + target}
      </Button>
    );
  }
  if (asked !== seen) {
    return (
      <Button disabled={off} onClick={() => setAsked(seen)}>
        {pull.checks === "none" ? "Merge without checks" : "Merge with open criteria"}
      </Button>
    );
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2">{doubts.join(" ")} Merge it?</legend>
      <div className="flex flex-wrap gap-2">
        <Button variant="main" disabled={off} onClick={() => merge(pull, true)}>
          {name + target}
        </Button>
        <Button onClick={() => setAsked(undefined)}>Cancel</Button>
      </div>
    </fieldset>
  );
}

type DraftProps = Pick<Props, "pull" | "actions">;

/** Says on GitHub that people can review it, or that they should wait. */
export function DraftButton({ pull, actions: { busy, turn } }: DraftProps) {
  if (busy === -pull.number) return <Button busy>Saving</Button>;
  return (
    <Button disabled={busy !== undefined} onClick={() => turn(pull)}>
      {pull.draft ? "Mark as ready for review" : "Turn into a draft"}
    </Button>
  );
}

/** Where a person solves what is in the way. */
export function BlockerLink({ pull: { blocker, checks, conflicts, route, url } }: { pull: Row }) {
  if (!blocker) return null;
  const isCheck = !conflicts && "method" in route && checks !== "none";
  return (
    <Button asChild>
      <Out href={isCheck ? `${url}/checks` : url} className="no-underline">
        {isCheck ? "See the checks" : "Open on GitHub"}
      </Out>
    </Button>
  );
}
