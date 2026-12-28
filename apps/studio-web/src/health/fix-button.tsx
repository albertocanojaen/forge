import { useState } from "react";
import type { Check } from "../../../../src/github/checks.js";
import { call, messageOf, refresh } from "../api.js";
import { Button } from "../components/button.js";
import { Problem } from "../components/parts.js";
import { PullDone } from "../components/pull.js";
import { notify } from "../components/toasts.js";

type Props = { repo: string; fix: NonNullable<Check["fix"]> };
type Pull = { number: number; url: string };

/** Lets Forge do what a check asks for, and looks at the repo again. */
export function FixButton({ repo, fix }: Props) {
  const [step, setStep] = useState<{ busy?: boolean; pull?: Pull; error?: string }>({});
  const start = async () => {
    setStep({ busy: true });
    try {
      const { pull } = await call<{ pull?: Pull }>(`repos/${repo}/checks/fix`, "POST", {
        id: fix.id,
      });
      if (!pull) {
        await refresh(`repos/${repo}/checks`);
        notify(`Done: ${fix.label}.`);
      }
      setStep(pull ? { pull } : {});
    } catch (error) {
      setStep({ error: messageOf(error) });
    }
  };
  if (step.pull) return <PullDone pull={step.pull} />;
  return (
    <>
      {step.error && <Problem text={step.error} />}
      <Button busy={step.busy} onClick={start}>
        {step.busy ? "Working" : fix.label}
      </Button>
    </>
  );
}
