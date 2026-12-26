import { type ReactNode, useEffect } from "react";
import type { Check } from "../../../../src/github/checks.js";
import { Button } from "../components/button.js";
import { Icon } from "../components/icon.js";
import { Command, Out, Page, PageHeader, Text } from "../components/parts.js";
import { FixButton } from "./fix-button.js";
import { SetupFilesBody } from "./setup-files.js";

/** An update of the harness is no step: a new repo works without it. */
type Area = Exclude<Check["area"], "Harness">;
const STEPS: Record<Area, { title: string; why: string }> = {
  Workflow: {
    title: "Add the files of Forge",
    why: "Open a pull request with them here, and merge it on GitHub. The workflow starts the agents, and `forge.yml` has your limits.",
  },
  Secrets: {
    title: "Give the agent its key",
    why: "Each run uses it, so it says who pays. It stays on GitHub, and Forge never sees it.",
  },
  Actions: {
    title: "Let GitHub Actions do the work",
    why: "The agents run there, and bring their work back as a pull request.",
  },
  Labels: {
    title: "Create the labels",
    why: "They say on GitHub which story starts, and which one stopped.",
  },
  Tests: {
    title: "Let the tests prove something",
    why: "A story is done when a test says so, so Forge must find the results.",
  },
  Access: {
    title: "Know who can do what",
    why: "This stops nothing. Read it once before the first story.",
  },
};
const ORDER: Area[] = ["Workflow", "Secrets", "Actions", "Labels", "Tests", "Access"];

type Props = { repo: string; checks: Check[]; loading: boolean; reload: () => void };

/** For a repo where nothing has run yet: what to do, one step after the other. */
export function SetupGuide({ repo, checks, loading, reload }: Props) {
  // Most steps end outside this page, so it looks again when the person comes back.
  useEffect(() => {
    addEventListener("focus", reload);
    return () => removeEventListener("focus", reload);
  }, [reload]);
  const steps = ORDER.flatMap((area) => {
    const own = checks.filter((one) => one.area === area);
    if (own.length === 0) return [];
    const state = own.some((one) => one.state === "missing")
      ? "missing"
      : own.some((one) => one.state !== "ok")
        ? "unknown"
        : "ok";
    return { area, own, state } as const;
  });
  const next = steps.findIndex(({ state }) => state === "missing");
  const done = steps.filter(({ state }) => state === "ok").length;
  return (
    <Page>
      <PageHeader
        title={`Set up ${repo.split("/")[1]}`}
        intro={`${done} of ${steps.length} steps are done. After the last one you can start your first story. Nothing runs before that.`}
      >
        <Button disabled={loading} onClick={reload}>
          {loading ? "Checking" : "Check again"}
        </Button>
      </PageHeader>
      <ol aria-label="Steps" className="mt-7 border-t border-ink">
        {steps.map(({ area, own, state }, i) => (
          <Step
            key={area}
            number={i + 1}
            title={STEPS[area].title}
            open={i === next}
            done={state === "ok"}
            word={
              state === "ok"
                ? "Done"
                : state === "unknown"
                  ? "Look at it"
                  : i === next
                    ? "Next"
                    : ""
            }
          >
            <p className="type-body mb-4 max-w-[780px] text-quiet">
              <Text>{STEPS[area].why}</Text>
            </p>
            {area === "Workflow" ? (
              <SetupFilesBody repo={repo} guided />
            ) : (
              <ul className="grid gap-5">
                {own.map((check) => (
                  <Todo key={check.name} repo={repo} check={check} />
                ))}
              </ul>
            )}
          </Step>
        ))}
      </ol>
      <p className="mt-6 text-quiet">
        You can plan before all of this is done: a plan needs nothing from GitHub Actions.
      </p>
    </Page>
  );
}

type StepProps = {
  number: number;
  title: string;
  word: string;
  open: boolean;
  done: boolean;
  children: ReactNode;
};

const Step = ({ number, title, word, open, done, children }: StepProps) => (
  <li className="border-b border-line">
    <details open={open}>
      <summary className="flex min-h-15 list-none items-center gap-4 hover:underline">
        <span
          className={`grid size-7 flex-none place-items-center border font-[650] ${open ? "border-ink bg-ink text-bg" : "border-edge"}`}
        >
          {done ? <Icon name="check" size={16} /> : number}
        </span>
        <h2 className="flex-1 text-[15px] font-[650]">{title}</h2>
        <span className={open ? "font-semibold" : "text-quiet"}>{word}</span>
      </summary>
      <div className="pb-6 pl-11 @max-md:pl-0">{children}</div>
    </details>
  </li>
);

type TodoProps = { repo: string; check: Check };

const Todo = ({ repo, check: { name, state, help, command, url, fix } }: TodoProps) => (
  <li className="flex items-start gap-3">
    <Icon name={state === "ok" ? "check" : state === "missing" ? "right" : "warning"} />
    <div className="grid min-w-0 flex-1 gap-2">
      <p className="font-semibold">
        <Text>{name}</Text>
      </p>
      {state !== "ok" && (
        <>
          <p className="text-quiet">
            {state === "unknown" && "Your login may not look at this. "}
            <Text>{help}</Text>
          </p>
          {fix && state === "missing" && (
            <div>
              <FixButton repo={repo} fix={fix} />
            </div>
          )}
          {command && <Command>{command}</Command>}
          {url && (
            <div>
              <Button asChild>
                <Out href={url} className="no-underline">
                  Open on GitHub
                </Out>
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  </li>
);
