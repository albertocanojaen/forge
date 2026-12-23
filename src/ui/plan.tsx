import { useCallback, useEffect, useRef, useState } from "react";
import type { TerminalState } from "../agent/terminal.js";
import type { PlanResult, PlanReview, ReviewedStory } from "../github/plan.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem } from "./parts.js";
import { AgentView } from "./terminal.js";

/** The review, with the text that it belongs to, because a person can go on writing. */
type Checked = PlanReview & { text: string };

export function PlanView({ repo }: { repo: string }) {
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<Checked>();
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
        const review = await call<PlanReview>(`repos/${repo}/plan/check`, "POST", { text });
        if (turn === last.current) setChecked({ ...review, text });
      } catch (error) {
        if (turn !== last.current) return;
        setChecked(undefined);
        setProblem(messageOf(error));
      } finally {
        if (turn === last.current) setBusy(false);
      }
    },
    [repo],
  );

  const agent = useLoad<TerminalState>(`repos/${repo}/agent`, () => 2);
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
        <AgentView repo={repo} state={agent} />
        <Prompt />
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
        {checked && <Review key={checked.text} repo={repo} checked={checked} />}
      </div>
    </div>
  );
}

function Prompt() {
  const { data, error, reload } = useLoad<{ prompt: string }>("plan-prompt");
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

const issues = (count: number) => (count === 1 ? "1 issue" : `${count} issues`);

function Review({ repo, checked }: { repo: string; checked: Checked }) {
  const [stories, setStories] = useState(checked.stories);
  const [keys, setKeys] = useState(
    checked.stories.filter(({ issue }) => !issue).map(({ key }) => key),
  );
  const [made, setMade] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const body = { text: checked.text, keys };
      const result = await call<PlanResult>(`repos/${repo}/plan/create`, "POST", body);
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
    <section>
      <h3>3. Create the issues</h3>
      <div className="form plan">
        {checked.brief && <p className="brief">{checked.brief}</p>}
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
        {problem && <Problem text={problem} />}
        {made > 0 && (
          <p className="done" role="status">
            <Icon name="review" />
            <span>
              {issues(made)} created. <a href={`#${repo}/backlog`}>See the backlog</a>
            </span>
          </p>
        )}
        {stories.some(({ issue }) => !issue) && (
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
        )}
      </div>
    </section>
  );
}

const StoryRow = ({ story: { title, text, needs, issue } }: { story: ReviewedStory }) => (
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
