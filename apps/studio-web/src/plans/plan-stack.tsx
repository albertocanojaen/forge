import { type ReactNode, useState } from "react";
import type { ListedPlan } from "../../../../src/server/app.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input } from "../components/form.js";
import { Fold, LINK, Loading, Page, PageHeader, Problem } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { TopBar } from "../components/top-bar.js";

type Props = {
  /** A repo, or the name that the server has for what has no repo yet. */
  repo: string;
  /** The number of the plan in the address, if there is one. */
  chosen: string | undefined;
  /** The address of a plan. */
  link: (plan: number) => string;
  /** Such as "Sprint 2", for the title of the next one. */
  suggest: (count: number) => string;
  /** What one of them is. */
  noun: "plan" | "project" | "template";
  children: (
    plan: ListedPlan,
    /** `next` ends this plan and starts another one. */
    stack: { next: () => void; busy: boolean },
  ) => ReactNode;
};

/** All plans of a repo. One is open, and the others stay as they are. */
export function PlanStack({ repo, chosen, link, suggest, noun, children }: Props) {
  const path = `plans/${repo}`;
  const { data, error, reload } = useLoad<{ plans: ListedPlan[] }>(path, () => 5);
  const [title, setTitle] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<"start" | "next" | "finish">();
  if (!data) {
    return (
      <Page>
        {error ? (
          <Problem text={error} retry={reload} />
        ) : (
          <Loading shape="text">{`Reading your ${noun}s`}</Loading>
        )}
      </Page>
    );
  }

  const { plans } = data;
  const open = plans.filter(({ done }) => !done);
  const old = plans.filter(({ done }) => done);
  const current = chosen ? plans.find(({ id }) => String(id) === chosen) : (open[0] ?? plans[0]);
  const run = async (what: "start" | "next" | "finish", work: () => Promise<void>) => {
    setBusy(what);
    setProblem(undefined);
    try {
      await work();
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(undefined);
      reload();
    }
  };
  const start = () =>
    run("start", async () => {
      const { id } = await call<{ id: number }>(path, "POST", { title });
      setTitle(undefined);
      location.hash = link(id);
    });
  const next = ({ id }: ListedPlan) =>
    run("next", async () => {
      const title = suggest(plans.length + 1);
      const { id: newest } = await call<{ id: number }>(path, "POST", { title });
      // After the new one is there, so that an error here loses nothing.
      await call(`${path}/${id}`, "POST", { done: true });
      location.hash = link(newest);
    });
  const finish = ({ id, done, title }: ListedPlan) =>
    run("finish", async () => {
      await call(`${path}/${id}`, "POST", { done: !done });
      // It stays open on the page, also when it is in the other list now.
      location.hash = link(id);
      if (!done) {
        notify(`${title} is done.`, {
          undo: async () => {
            await call(`${path}/${id}`, "POST", { done: false });
            reload();
          },
        });
      }
    });
  return (
    <>
      <TopBar
        label={`Your ${noun}s`}
        tabs={open.map((plan) => ({
          id: String(plan.id),
          title: plan.title,
          href: link(plan.id),
          note: noun === "plan" ? stateOf(plan) : undefined,
        }))}
        current={current && String(current.id)}
        add={`New ${noun}`}
        onAdd={() => setTitle(suggest(plans.length + 1))}
      />
      <Page>
        {title !== undefined && (
          <form
            className="mb-8 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              start();
            }}
          >
            <Field label={`Title of the new ${noun}`} className="w-80 max-w-full">
              <Input
                value={title}
                required
                maxLength={80}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              variant="main"
              className="h-11"
              busy={busy === "start"}
              disabled={busy !== undefined}
            >
              {busy === "start" ? "Starting" : "Start"}
            </Button>
            <Button className="h-11" onClick={() => setTitle(undefined)}>
              Cancel
            </Button>
          </form>
        )}
        {problem && <Problem text={problem} />}
        {current ? (
          <div key={current.id}>
            <PageHeader title={current.title}>
              <Button
                busy={busy === "finish"}
                disabled={busy !== undefined}
                onClick={() => finish(current)}
              >
                {current.done ? "Open it again" : "Mark as done"}
              </Button>
            </PageHeader>
            {children(current, { next: () => next(current), busy: busy === "next" })}
          </div>
        ) : (
          <Problem text={`There is no such ${noun}. Choose one from the list.`} />
        )}
        {old.length > 0 && (
          <Fold
            className="mt-8 border-t border-line"
            open={current?.done}
            title={`Done (${old.length})`}
          >
            <ul className="grid gap-1">
              {old.map((plan) => (
                <li key={plan.id}>
                  <a
                    href={link(plan.id)}
                    className={LINK}
                    aria-current={plan === current ? "page" : undefined}
                  >
                    {plan.title}
                  </a>{" "}
                  {noun === "plan" && <span className="text-quiet">{stateOf(plan)}</span>}
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </Page>
    </>
  );
}

/** How far a plan is, in some words. */
export function stateOf({ progress, sprint, stories }: ListedPlan): string {
  if (progress && progress.all > 0) return `${sprint}: ${progress.done} of ${progress.all} done`;
  if (stories === 0) return "Empty";
  return stories === 1 ? "1 story" : `${stories} stories`;
}
