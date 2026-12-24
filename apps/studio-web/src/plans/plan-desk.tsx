import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { TerminalState } from "../../../../src/agent/terminal.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, TextArea } from "../components/form.js";
import { CopyButton, Fold, Loading, Plain, Problem, Section } from "../components/parts.js";
import { AgentView } from "./agent-view.js";

/** The agent on one side, and what it made on the other. */
export const Desk = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-2 gap-x-10 *:min-w-0 @max-lg:grid-cols-1">{children}</div>
);

type Props<Review> = {
  /** Whose agent it is: a repo or the draft of new projects, and the number of the plan. */
  place: string;
  /** What gives the review of a text, and the prompt. */
  check: string;
  prompt: string;
  /** When something comes before it. */
  firstStep?: number;
  /** Shows the review of exactly this text. */
  children: (review: Review, text: string) => ReactNode;
};

export function PlanDesk<Review>(props: Props<Review>) {
  const { place, check: path, prompt, firstStep = 1, children } = props;
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<{ review: Review; text: string }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Only the newest check counts, also when an older one answers later. */
  const last = useRef(0);
  const check = useCallback(
    async (text: string) => {
      last.current += 1;
      const turn = last.current;
      setBusy(true);
      setProblem(undefined);
      try {
        const review = await call<Review>(path, "POST", { text });
        if (turn === last.current) setChecked({ review, text });
      } catch (error) {
        if (turn !== last.current) return;
        setChecked(undefined);
        setProblem(messageOf(error));
      } finally {
        if (turn === last.current) setBusy(false);
      }
    },
    [path],
  );

  const agent = useLoad<TerminalState>(`plans/${place}/agent`, () => 2);
  const { plan, problem: unread } = agent.data ?? {};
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
  return (
    <Desk>
      <Section title={`${firstStep}. Make a plan with your agent`}>
        <AgentView place={place} state={agent} />
        <Prompt path={prompt} />
      </Section>
      <div>
        <Section title={`${firstStep + 1}. Check the plan`}>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              check(text);
            }}
          >
            {unread && <Problem text={unread} />}
            {news && edited && (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-ink px-4 py-3">
                <p>The agent changed its plan. Your text is still here.</p>
                <Button onClick={() => use(news)}>Use the plan of the agent</Button>
              </div>
            )}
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
            {problem && <Problem text={problem} />}
            <div>
              <Button type="submit" variant={checked ? "plain" : "main"} disabled={busy}>
                {busy ? "Checking" : "Check the plan"}
              </Button>
            </div>
          </form>
        </Section>
        {checked && (
          <Fragment key={checked.text}>{children(checked.review, checked.text)}</Fragment>
        )}
      </div>
    </Desk>
  );
}

function Prompt({ path }: { path: string }) {
  const { data, error, reload } = useLoad<{ prompt: string }>(path);
  return (
    <Fold title="Use an agent outside this page" className="mt-2">
      <p className="mb-3 text-quiet">
        Give this prompt to any agent, and put the plan that it writes in the field.
      </p>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading the prompt</Loading>}
      {data && (
        <>
          <CopyButton text={data.prompt}>Copy the prompt</CopyButton>
          <Plain className="mt-3 max-h-80">{data.prompt}</Plain>
        </>
      )}
    </Fold>
  );
}
