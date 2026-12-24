import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { TerminalState } from "../agent/terminal.js";
import type { PlanResult, PlanReview, ReviewedStory } from "../github/plan.js";
import type { RefineReview } from "../github/refine.js";
import { call, messageOf, useLoad } from "./api.js";
import { WrittenFiles } from "./files.js";
import { Icon, Out, Problem } from "./parts.js";
import { PlanStack } from "./stack.js";
import { AgentView } from "./terminal.js";

type DeskProps<Review> = {
  /** Whose agent it is: a repo or the draft of new projects, and the number of the plan. */
  place: string;
  /** What gives the review of a text, and the prompt. */
  check: string;
  prompt: string;
  /** Shows the review of exactly this text. */
  children: (review: Review, text: string) => ReactNode;
};

export const PlanView = ({ repo, plan }: { repo: string; plan: string | undefined }) => (
  <PlanStack
    repo={repo}
    chosen={plan}
    link={(id) => `${repo}/plan/${id}`}
    suggest={(count) => `Sprint ${count}`}
  >
    {({ id, issue }) => {
      const path = issue ? `repos/${repo}/issues/${issue}/refine` : `repos/${repo}/plan`;
      return (
        <PlanDesk<RefineReview>
          place={`${repo}/${id}`}
          check={`${path}/check`}
          prompt={issue ? `${path}/prompt` : "plan-prompt"}
        >
          {({ replaces, ...review }, text) =>
            replaces ? (
              <Replace {...{ repo, path, text }} old={replaces} />
            ) : (
              <Review {...{ repo, path, review, text }} />
            )
          }
        </PlanDesk>
      );
    }}
  </PlanStack>
);

/** The agent on one side, and its plan with the review on the other. */
export function PlanDesk<Review>({ place, check: path, prompt, children }: DeskProps<Review>) {
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<{ review: Review; text: string }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  // A later answer counts more than an earlier one that took longer.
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
    <div className="desk">
      <section>
        <h3>1. Make a plan with your agent</h3>
        <AgentView place={place} state={agent} />
        {agent.data && <WrittenFiles place={place} written={agent.data.written} />}
        <Prompt path={prompt} />
      </section>
      <div>
        <section>
          <h3>2. Check the plan</h3>
          <form
            className="form plan"
            onSubmit={(event) => {
              event.preventDefault();
              check(text);
            }}
          >
            {unread && <Problem text={unread} />}
            {news && edited && (
              <div className="note">
                <p>The agent changed its plan. Your text is still here.</p>
                <button type="button" onClick={() => use(news)}>
                  Use the plan of the agent
                </button>
              </div>
            )}
            <label>
              Text of forge-plan.yaml
              <textarea
                className="code"
                rows={12}
                value={text}
                onChange={(event) => setText(event.target.value)}
                required
                spellCheck={false}
              />
            </label>
            <label>
              Or choose the file
              <input
                type="file"
                accept=".yaml,.yml"
                onChange={async ({ target }) => {
                  const file = target.files?.[0];
                  if (file) setText(await file.text());
                }}
              />
            </label>
            {problem && <Problem text={problem} />}
            <button type="submit" className={checked ? undefined : "main"} disabled={busy}>
              {busy ? "Checking…" : "Check the plan"}
            </button>
          </form>
        </section>
        {checked && (
          <Fragment key={checked.text}>{children(checked.review, checked.text)}</Fragment>
        )}
      </div>
    </div>
  );
}

function Prompt({ path }: { path: string }) {
  const { data, error, reload } = useLoad<{ prompt: string }>(path);
  const [word, setWord] = useState("Copy the prompt");
  const copy = (prompt: string) =>
    navigator.clipboard.writeText(prompt).then(
      () => setWord("Copied"),
      () => setWord("Select it below to copy"),
    );
  return (
    <details className="fold elsewhere">
      <summary>
        <Icon name="open" />
        Use an agent outside this page
      </summary>
      <div className="form">
        <p className="quiet">
          Give this prompt to any agent, and put the plan that it writes in the field.
        </p>
        {error && <Problem text={error} retry={reload} />}
        {data && (
          <>
            <button type="button" onClick={() => copy(data.prompt)} aria-live="polite">
              {word}
            </button>
            <pre>{data.prompt}</pre>
          </>
        )}
      </div>
    </details>
  );
}

export const issues = (count: number) => (count === 1 ? "1 issue" : `${count} issues`);

type OldText = NonNullable<RefineReview["replaces"]>;
type ReplaceProps = { repo: string; path: string; text: string; old: OldText };

/** The issue is small enough, so its text gets better and no other issue is made. */
function Replace({ repo, path, text, old: { number, title, diff, digest } }: ReplaceProps) {
  const [state, setState] = useState<"open" | "busy" | "done">("open");
  const [problem, setProblem] = useState<string>();
  const replace = async () => {
    setState("busy");
    setProblem(undefined);
    try {
      await call(`${path}/replace`, "POST", { text, digest });
      setState("done");
    } catch (error) {
      setProblem(messageOf(error));
      setState("open");
    }
  };
  return (
    <section>
      <h3>3. Replace the text of the issue</h3>
      <div className="form plan more">
        <p className="quiet">
          #{number} {title}. Lines with "-" go away, and lines with "+" are new.
        </p>
        <pre>{diff}</pre>
        {problem && <Problem text={problem} />}
        {state === "done" ? (
          <p className="done" role="status">
            <Icon name="review" />
            <span>
              #{number} has the new text. <a href={`#${repo}/backlog`}>See the backlog</a>
            </span>
          </p>
        ) : (
          <button type="button" className="main" disabled={state === "busy"} onClick={replace}>
            {state === "busy" ? "Replacing…" : `Replace the text of #${number}`}
          </button>
        )}
      </div>
    </section>
  );
}

type ReviewProps = { repo: string; path: string; review: PlanReview; text: string };

function Review({ repo, path, review, text }: ReviewProps) {
  const [stories, setStories] = useState(review.stories);
  const [keys, setKeys] = useState(
    review.stories.filter(({ issue }) => !issue).map(({ key }) => key),
  );
  const [made, setMade] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { spec, uncovered = [] } = review;
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const body = { text, keys };
      const result = await call<PlanResult>(`${path}/create`, "POST", body);
      const issueOf = (key: string) => result.created.find((one) => one.key === key);
      setStories((old) => old.map((one) => ({ ...one, issue: issueOf(one.key) ?? one.issue })));
      setKeys((old) => (result.error ? old.filter((key) => !issueOf(key)) : []));
      setMade((old) => old + result.created.length);
      setProblem(result.error);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = (key: string, on: boolean) =>
    setKeys((old) => (on ? [...old, key] : old.filter((other) => other !== key)));
  return (
    <>
      {spec && <Spec {...{ path, text, spec }} />}
      <section>
        <h3>{spec ? "4" : "3"}. Create the issues</h3>
        <div className="form plan">
          {review.brief && <p className="brief">{review.brief}</p>}
          <p className="quiet">
            Read each story. An agent will work from this text, but only after you start it.
          </p>
          <ul className="stories">
            {stories.map((story) => (
              <li key={story.key} className="story file">
                <input
                  type="checkbox"
                  aria-label={`Create ${story.title}`}
                  checked={keys.includes(story.key)}
                  disabled={busy || !!story.issue}
                  onChange={({ target }) => choose(story.key, target.checked)}
                />
                <StoryRow story={story} />
              </li>
            ))}
          </ul>
          {uncovered.length > 0 && (
            <p className="note" role="note">
              No story yet for: {uncovered.join(", ")}
            </p>
          )}
          {problem && <Problem text={problem} />}
          {made > 0 && (
            <p className="done" role="status">
              <Icon name="review" />
              <span>
                {issues(made)} created. <a href={`#${repo}/backlog`}>See the backlog</a>
              </span>
            </p>
          )}
          {spec && spec.state !== "merged" ? (
            <p className="quiet">You can create them after the spec is merged.</p>
          ) : (
            stories.some(({ issue }) => !issue) && (
              <button
                type="button"
                className="main"
                disabled={busy || keys.length === 0}
                onClick={create}
              >
                {busy
                  ? "Creating…"
                  : keys.length === 0
                    ? "Choose a story"
                    : `Create ${issues(keys.length)} in ${repo}`}
              </button>
            )
          )}
        </div>
      </section>
    </>
  );
}

type SpecProps = { path: string; text: string; spec: NonNullable<PlanReview["spec"]> };

/** The goal goes in the repo first, and only a person can approve it. */
function Spec({ path, text, spec }: SpecProps) {
  const [pull, setPull] = useState(spec.pull);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      setPull(await call<NonNullable<typeof pull>>(`${path}/spec`, "POST", { text }));
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h3>3. Approve the spec</h3>
      <div className="form plan">
        <ul className="stories">
          <li className="story file">
            <details>
              <summary>
                <span className="title">{spec.path}</span>
                <span className={pull ? "check" : "quiet"}>
                  {spec.state === "merged" ? "Merged" : pull ? "Waits for you" : "New"}
                </span>
                <Icon name="open" />
              </summary>
              <pre>{spec.text}</pre>
            </details>
          </li>
        </ul>
        {problem && <Problem text={problem} />}
        {spec.state !== "merged" &&
          (pull ? (
            <p role="status">
              Read and merge <Out href={pull.url}>pull request #{pull.number}</Out>. Then check the
              plan again.
            </p>
          ) : (
            <button type="button" className="main" disabled={busy} onClick={open}>
              {busy ? "Opening…" : "Open a pull request with the spec"}
            </button>
          ))}
      </div>
    </section>
  );
}

export const StoryRow = ({ story: { title, text, needs, issue } }: { story: ReviewedStory }) => (
  <details>
    <summary>
      <span className="title">{title}</span>
      <span className="quiet">
        {issue ? `Issue #${issue.number}` : needs.length > 0 && `After ${needs.join(", ")}`}
      </span>
      <Icon name="open" />
    </summary>
    <pre>{text}</pre>
    {issue && (
      <p className="links">
        <Out href={issue.url}>Open issue #{issue.number}</Out>
      </p>
    )}
  </details>
);
