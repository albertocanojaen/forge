import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { AgentChoice, TerminalState } from "../../../../src/agent/terminal.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, TextArea } from "../components/form.js";
import { CopyButton, Fold, Loading, Plain, Problem } from "../components/parts.js";
import { type Step, Steps } from "../components/steps.js";
import { AgentView } from "./agent-view.js";

export type Desk<Review> = {
  review: Review;
  /** The plan that this review is about. */
  text: string;
  go: (step: string) => void;
  /** Reviews the same text again, because something changed on GitHub. */
  again: () => Promise<Review | undefined>;
};

type Props<Review> = {
  /** Whose agent it is: a repo or the draft of new projects, and the number of the plan. */
  place: string;
  /** What gives the review of a text, and the prompt. */
  check: string;
  prompt: string;
  /** What the agent does with the person. */
  about: string;
  /** What comes before the agent. */
  before?: (go: (step: string) => void) => Step;
  /** The names of the steps after the agent, until there is a plan. */
  later: string[];
  /** Such as "3 stories". */
  sum: (review: Review) => string;
  /** The steps after the agent, for a plan without mistakes. */
  children: (desk: Desk<Review>) => Step[];
};

/** The step with the agent. */
export const AGENT = "agent";
/** The first step that is not done, as soon as the plan is checked. */
const NEXT = "next";

export function PlanDesk<Review>(props: Props<Review>) {
  const { place, check: path, prompt, about, before: first, later, sum, children } = props;
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<{ review: Review; text: string }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Only the newest check counts, also when an older one answers later. */
  const last = useRef(0);
  const check = useCallback(
    async (text: string): Promise<Review | undefined> => {
      last.current += 1;
      const turn = last.current;
      setBusy(true);
      setProblem(undefined);
      try {
        const review = await call<Review>(path, "POST", { text });
        if (turn !== last.current) return undefined;
        setChecked({ review, text });
        return review;
      } catch (error) {
        if (turn !== last.current) return undefined;
        setChecked(undefined);
        setProblem(messageOf(error));
        return undefined;
      } finally {
        if (turn === last.current) setBusy(false);
      }
    },
    [path],
  );

  const agent = useLoad<TerminalState>(`plans/${place}/agent`, () => 2);
  const agents = useLoad<{ agents: AgentChoice[] }>("agents").data?.agents;
  const { plan, problem: unread, running } = agent.data ?? {};
  /** The plan of the agent that is in the field. Text of a person is not replaced without a click. */
  const [used, setUsed] = useState("");
  const use = useCallback(
    (plan: string) => {
      setUsed(plan);
      setText(plan);
      check(plan);
    },
    [check],
  );
  const news = plan?.trim() && plan !== used ? plan : undefined;
  const edited = text !== used;
  useEffect(() => {
    if (news && !edited) use(news);
  }, [news, edited, use]);

  const [step, setStep] = useState<string>();
  const before = first?.(setStep);
  const desk = checked && {
    ...checked,
    go: setStep,
    again: () => check(checked.text),
  };
  const after: Step[] = desk
    ? children(desk).map((one) => ({
        ...one,
        // Another text starts these steps from the beginning.
        content: one.content && <div key={checked.text}>{one.content}</div>,
      }))
    : later.map((name) => ({ id: name, name }));
  const next = desk && (after.find(({ done }) => !done) ?? after.at(-1))?.id;

  // Where the work goes on after a reload. Later only a person changes the step.
  const start =
    !agent.data || (!running && plan?.trim() && !checked && !problem)
      ? undefined
      : running || problem || unread
        ? AGENT
        : checked
          ? NEXT
          : (before?.id ?? AGENT);
  useEffect(() => {
    if (start) setStep((old) => old ?? start);
  }, [start]);
  useEffect(() => {
    // Only once, so that the end of a step does not take it away.
    if (step === NEXT && next) setStep(next);
  }, [step, next]);
  const open = [before, ...after].find((one) => one?.id === step && one?.content)?.id ?? AGENT;

  const own = agents && !agents.some(({ installed }) => installed);
  const steps: Step[] = [
    ...(before ? [before] : []),
    {
      id: AGENT,
      name: "Plan",
      done: !!checked,
      note: running ? "Agent is running" : problem ? "Has mistakes" : undefined,
      content: (
        <>
          {(problem ?? unread) && <Problem text={problem ?? unread ?? ""} />}
          {news && edited ? (
            <Notice text="The agent changed its plan. Your text is still here.">
              <Button onClick={() => use(news)}>Use the plan of the agent</Button>
            </Notice>
          ) : (
            checked && (
              <Notice text={`The plan is ready: ${sum(checked.review)}.`}>
                <Button variant="main" onClick={() => setStep(NEXT)}>
                  Review the plan
                </Button>
              </Notice>
            )
          )}
          <AgentView place={place} state={agent} about={about} onStart={() => setStep(AGENT)} />
          <Fold
            title="Write or paste the plan yourself"
            open={own || undefined}
            className="mt-4 border-t border-line"
          >
            <form
              className="grid gap-4"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await check(text)) setStep(NEXT);
              }}
            >
              <Field label="Text of forge-plan.yaml">
                <TextArea
                  rows={12}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  required
                />
              </Field>
              <Field label="Or choose the file">
                <input
                  type="file"
                  className="text-quiet file:mr-3 file:h-10 file:border file:border-edge file:bg-transparent file:px-4 file:font-semibold file:text-ink hover:file:bg-soft"
                  accept=".yaml,.yml"
                  onChange={async ({ target }) => {
                    const file = target.files?.[0];
                    if (file) setText(await file.text());
                  }}
                />
              </Field>
              <div>
                <Button type="submit" variant={checked ? "plain" : "main"} busy={busy}>
                  {busy ? "Checking" : "Check the plan"}
                </Button>
              </div>
            </form>
            <Prompt path={prompt} />
          </Fold>
        </>
      ),
    },
    ...after,
  ];
  return <Steps steps={steps} current={open} onStep={setStep} />;
}

const Notice = ({ text, children }: { text: string; children: ReactNode }) => (
  <div
    role="status"
    className="mb-5 flex flex-wrap items-center justify-between gap-3 border border-ink px-4 py-3"
  >
    <p>{text}</p>
    {children}
  </div>
);

function Prompt({ path }: { path: string }) {
  const { data, error, reload } = useLoad<{ prompt: string }>(path);
  return (
    <Fold title="Use an agent outside this page" className="mt-2">
      <p className="mb-3 text-quiet">Give it this prompt, and paste the plan that it writes.</p>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="code" count={5}>
          Reading the prompt
        </Loading>
      )}
      {data && (
        <>
          <CopyButton text={data.prompt}>Copy the prompt</CopyButton>
          <Plain className="mt-3 max-h-80">{data.prompt}</Plain>
        </>
      )}
    </Fold>
  );
}
