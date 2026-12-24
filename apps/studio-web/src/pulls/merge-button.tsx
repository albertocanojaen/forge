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

/** Merges with the one right method. Without checks, it asks once more. */
export function MergeButton({ pull, actions: { busy, merge }, variant, target = "" }: Props) {
  // Of one commit, because a person says yes to what they saw.
  const [asked, setAsked] = useState<string>();
  if (!("method" in pull.route) || pull.blocker) return null;
  const name = BUTTONS[pull.route.method];
  const off = busy !== undefined;
  if (busy === pull.number) return <Button disabled>Merging</Button>;
  if (pull.checks !== "none") {
    return (
      <Button variant={variant} disabled={off} onClick={() => merge(pull)}>
        {name + target}
      </Button>
    );
  }
  if (asked !== pull.sha) {
    return (
      <Button disabled={off} onClick={() => setAsked(pull.sha)}>
        Merge without checks
      </Button>
    );
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2">Nothing has tested this change. Merge it?</legend>
      <div className="flex flex-wrap gap-2">
        <Button variant="main" disabled={off} onClick={() => merge(pull, true)}>
          {name + target}
        </Button>
        <Button onClick={() => setAsked(undefined)}>Cancel</Button>
      </div>
    </fieldset>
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
