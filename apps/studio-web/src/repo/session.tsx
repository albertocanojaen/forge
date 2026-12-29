import { type ReactNode, useEffect } from "react";
import type { RunStep, StepState } from "../../../../src/core/run-steps.js";
import type { Changed } from "../../../../src/github/session.js";
import { useLoad } from "../api.js";
import { Icon, type IconName } from "../components/icon.js";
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
  const rounds = new Set(data?.steps.map(({ round }) => round)).size;
  return (
    <Section title="Steps on GitHub">
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="rows" count={6}>
          Reading the run
        </Loading>
      )}
      {data && (
        <Shown steps={data.steps} folded={!active}>
          <ol aria-label="Steps on GitHub" className="border-t border-ink">
            {data.steps.map(({ id, name, round, state, url, seconds }) => {
              const { word, icon, color } = STATES[state];
              return (
                <li
                  key={id}
                  className={`flex min-h-11 items-center gap-3 border-b border-line ${state === "waiting" ? "text-quiet" : ""}`}
                >
                  <span className="w-[18px] flex-none">
                    {icon && (
                      <Icon
                        name={icon}
                        className={state === "running" ? "motion-safe:animate-spin" : (color ?? "")}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    {name}
                    {rounds > 1 && id !== "report" && (
                      <span className="text-quiet">, round {round}</span>
                    )}
                  </span>
                  <span className="text-quiet">{seconds !== undefined && lengthOf(seconds)}</span>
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
      )}
    </Section>
  );
}

/** What the pull request changes in the repo. */
export function ChangedFiles({ repo, pull }: { repo: string; pull: number }) {
  const { data, error, reload } = useLoad<Changed>(`repos/${repo}/pulls/${pull}/files`, () => 15);
  return (
    <Section title="Changed files">
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading the changes</Loading>}
      {data && (
        <ul aria-label="Changed files" className="border-t border-ink">
          {data.files.map(({ path, status, added, removed, diff }) => (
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
                    <DiffView diff={diff} name={path} />
                  ) : (
                    <p className="text-quiet">GitHub shows no text for this file.</p>
                  )
                }
              </LateFold>
            </li>
          ))}
        </ul>
      )}
      {data?.more && <p className="mt-3 text-quiet">The pull request has more files on GitHub.</p>}
    </Section>
  );
}
