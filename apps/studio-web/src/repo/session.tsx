import { type ReactNode, useEffect, useRef, useState } from "react";
import type { RunStep, StepState } from "../../../../src/core/run-steps.js";
import type { Changed } from "../../../../src/github/session.js";
import { useLoad } from "../api.js";
import { Icon, type IconName, Spinner } from "../components/icon.js";
import { Code, Fold, LateFold, Loading, Out, Problem, Section } from "../components/parts.js";
import { DiffView } from "../files/diff-view.js";

const STATES: Record<StepState, { word: string; icon?: IconName; color?: string }> = {
  waiting: { word: "Waiting" },
  running: { word: "Running", icon: "again", color: "font-semibold" },
  done: { word: "Done", icon: "check" },
  failed: { word: "Failed", icon: "close", color: "text-bad" },
  cancelled: { word: "Cancelled", icon: "minus" },
};

const isActive = ({ state }: RunStep) => state === "running" || state === "waiting";

const lengthOf = (seconds: number) =>
  seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

/** The time of a step that runs. It goes on between two answers of the server, and never back. */
function Running({ seconds }: { seconds: number }) {
  const start = useRef(Number.POSITIVE_INFINITY);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    start.current = Math.min(start.current, Date.now() - seconds * 1_000);
    setNow(Date.now());
  }, [seconds]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return lengthOf(Math.max(seconds, Math.floor((now - start.current) / 1_000)));
}

/** Such as "All 6 steps are done". */
function sumOf(steps: RunStep[]): string {
  const bad = steps.filter(({ state }) => state === "failed" || state === "cancelled");
  const done = steps.filter(({ state }) => state === "done").length;
  if (done === steps.length) return `All ${done} steps are done`;
  const names = bad.map(({ name, state }) => `${name}: ${STATES[state].word.toLowerCase()}`);
  return [...names, `${done} of ${steps.length} steps are done`].join(". ");
}

type ShownProps = { steps: RunStep[]; folded: boolean; children: ReactNode };

/** One line is enough for steps that ended well. */
const Shown = ({ steps, folded, children }: ShownProps) =>
  folded && steps.length > 0 && !steps.some(isActive) ? (
    <Fold
      title={sumOf(steps)}
      open={steps.some(({ state }) => state === "failed")}
      className="border-t border-b border-t-ink border-b-line"
    >
      {children}
    </Fold>
  ) : (
    children
  );

type StepListProps = { name: string; steps: RunStep[]; folded: boolean };

export function StepList({ name, steps, folded }: StepListProps) {
  const rounds = new Set(steps.map(({ round }) => round)).size;
  return (
    <Shown steps={steps} folded={folded}>
      <ol aria-label={name} className="border-t border-ink">
        {steps.map(({ id, name, round, state, url, seconds }) => {
          const { word, icon, color } = STATES[state];
          return (
            <li
              key={id}
              className={`flex min-h-11 items-center gap-3 border-b border-line ${state === "waiting" ? "text-quiet" : ""}`}
            >
              <span className="w-[18px] flex-none">
                {state === "running" ? (
                  <Spinner />
                ) : (
                  icon && <Icon name={icon} className={color ?? ""} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                {name}
                {rounds > 1 && id !== "report" && (
                  <span className="text-quiet">, round {round}</span>
                )}
              </span>
              <span className="text-quiet tabular-nums">
                {seconds !== undefined &&
                  (state === "running" ? <Running seconds={seconds} /> : lengthOf(seconds))}
              </span>
              <span className={`w-20 ${color ?? ""}`}>{word}</span>
              <span className="w-8">
                {url && (
                  <Out
                    href={url}
                    aria-label={`Log of ${name}${round > 1 ? `, round ${round}` : ""}`}
                  >
                    Log
                  </Out>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </Shown>
  );
}

/** What GitHub Actions does for the story, from the newest run. */
export function Workflow({ repo, run, active }: { repo: string; run: string; active: boolean }) {
  const [, id] = /\/actions\/runs\/(\d+)/.exec(run) ?? [];
  const { data, error, reload } = useLoad<{ steps: RunStep[] }>(
    `repos/${repo}/runs/${id}/steps`,
    (found) => (active || found?.steps.some(isActive) ? 5 : 60),
    id !== undefined,
  );
  // The story knows first that the run ended.
  useEffect(() => {
    if (!active && id) reload();
  }, [active, id, reload]);
  if (!id) return null;
  return (
    <Section title="Steps on GitHub">
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="rows" count={6}>
          Reading the run
        </Loading>
      )}
      {data && <StepList name="Steps on GitHub" steps={data.steps} folded={!active} />}
    </Section>
  );
}

type FileListProps = { files: Changed["files"]; noText: string; rest?: string };

/** `rest` says who shows the lines of a file that is too long for the page. */
export const FileList = ({ files, noText, rest }: FileListProps) => (
  <ul aria-label="Changed files" className="border-t border-ink">
    {files.map(({ path, status, added, removed, diff }) => (
      <li key={path} className="border-b border-line">
        <LateFold
          title={
            <>
              <Code>{path}</Code>
              <span className="flex-none text-quiet">
                {status === "added" ? "New, " : status === "removed" ? "Deleted, " : ""}
                <span className="text-good">+{added}</span>{" "}
                <span className="text-bad">−{removed}</span>
              </span>
            </>
          }
        >
          {() =>
            diff ? (
              <DiffView diff={diff} name={path} rest={rest} />
            ) : (
              <p className="text-quiet">{noText}</p>
            )
          }
        </LateFold>
      </li>
    ))}
  </ul>
);

/** What the pull request changes in the repo. */
export function ChangedFiles({ repo, pull }: { repo: string; pull: number }) {
  const { data, error, reload } = useLoad<Changed>(`repos/${repo}/pulls/${pull}/files`, () => 15);
  return (
    <Section title="Changed files">
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading the changes</Loading>}
      {data && <FileList files={data.files} noText="GitHub shows no text for this file." />}
      {data?.more && <p className="mt-3 text-quiet">The pull request has more files on GitHub.</p>}
    </Section>
  );
}
