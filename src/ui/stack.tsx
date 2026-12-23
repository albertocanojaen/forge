import { type ReactNode, useState } from "react";
import type { ListedPlan } from "../server/app.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem, Skeleton } from "./parts.js";
import "./stack.css";

type Props = {
  /** A repo, or the draft of the projects that have none yet. */
  repo: string;
  /** The number of the plan in the address, if there is one. */
  chosen: string | undefined;
  /** The address of a plan. */
  link: (plan: number) => string;
  /** Such as "Sprint 2", for the title of the next one. */
  suggest: (count: number) => string;
  /** What one of them is. */
  noun?: "plan" | "template";
  children: (plan: ListedPlan) => ReactNode;
};

/** All plans of a repo. One is open, and the others stay as they are. */
export function PlanStack({ repo, chosen, link, suggest, noun = "plan", children }: Props) {
  const path = `plans/${repo}`;
  const { data, error, reload } = useLoad<{ plans: ListedPlan[] }>(path, () => 20);
  const [title, setTitle] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!data) return error ? <Problem text={error} retry={reload} /> : <Skeleton rows={3} />;

  const { plans } = data;
  const open = plans.filter(({ done }) => !done);
  const old = plans.filter(({ done }) => done);
  const current = chosen ? plans.find(({ id }) => String(id) === chosen) : (open[0] ?? plans[0]);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const start = () =>
    run(async () => {
      const { id } = await call<{ id: number }>(path, "POST", { title });
      setTitle(undefined);
      location.hash = link(id);
    });
  const row = (plan: ListedPlan) => (
    <li key={plan.id}>
      <a href={`#${link(plan.id)}`} aria-current={plan === current ? "true" : undefined}>
        <span>{plan.title}</span>
        {noun === "plan" && <span className="quiet">{stateOf(plan)}</span>}
      </a>
    </li>
  );
  return (
    <>
      <section className="stack">
        <div className="heading">
          <h3>{noun === "plan" ? "Plans" : "Your new templates"}</h3>
          {title === undefined && (
            <button type="button" onClick={() => setTitle(suggest(plans.length + 1))}>
              New {noun}
            </button>
          )}
        </div>
        {title !== undefined && (
          <form
            className="inline"
            onSubmit={(event) => {
              event.preventDefault();
              start();
            }}
          >
            <label>
              Title of the new {noun}
              <input
                value={title}
                required
                maxLength={80}
                // biome-ignore lint/a11y/noAutofocus: the person asked for this field.
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <button type="submit" className="main" disabled={busy}>
              {busy ? "Starting…" : "Start"}
            </button>
            <button type="button" onClick={() => setTitle(undefined)}>
              Cancel
            </button>
          </form>
        )}
        {problem && <Problem text={problem} />}
        <ul>{open.map(row)}</ul>
        {old.length > 0 && (
          <details className="fold" open={current?.done}>
            <summary>
              <Icon name="open" />
              Done ({old.length})
            </summary>
            <ul>{old.map(row)}</ul>
          </details>
        )}
      </section>
      {current ? (
        <div key={current.id}>
          <div className="heading current">
            <h3>{current.title}</h3>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await call(`${path}/${current.id}`, "POST", { done: !current.done });
                  // It stays open on the page, also when it is in the other list now.
                  location.hash = link(current.id);
                })
              }
            >
              {current.done ? "Open it again" : "Mark as done"}
            </button>
          </div>
          {children(current)}
        </div>
      ) : (
        <Problem text={`There is no such ${noun}. Choose one from the list.`} />
      )}
    </>
  );
}

const count = (stories: number) => (stories === 1 ? "1 story" : `${stories} stories`);
function stateOf({ progress, sprint, stories }: ListedPlan): string {
  if (progress && progress.all > 0) return `${sprint}: ${progress.done} of ${progress.all} done`;
  return stories === 0 ? "Empty" : count(stories);
}
