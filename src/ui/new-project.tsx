import { useEffect, useState } from "react";
import type { ProjectJob, ProjectReview } from "../server/new-project.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem } from "./parts.js";
import { issues, PlanDesk, StoryRow } from "./plan.js";

/** The name that the server has for a project without a repo. */
const DRAFT = "-/new";

type Props = { onAdd: (repos: string[]) => void };

export const NewProject = ({ onAdd }: Props) => (
  <>
    <div className="heading">
      <h2>New project</h2>
    </div>
    <p className="quiet">
      Tell your agent what you want to build. Nothing is created until you have read the plan and
      say yes.
    </p>
    <PlanDesk<ProjectReview> repo={DRAFT} check="new/check" prompt="new-prompt">
      {(review, text) => <Create review={review} text={text} onAdd={onAdd} />}
    </PlanDesk>
  </>
);

function Create({ review, text, onAdd }: Props & { review: ProjectReview; text: string }) {
  const { name, owners, commands, stories, brief, template, parts, decisions } = review;
  const [owner, setOwner] = useState(owners[0] ?? "");
  const [hidden, setHidden] = useState(true);
  const [problem, setProblem] = useState<string>();
  const [asked, setAsked] = useState(false);
  const repo = `${owner}/${name}`;
  const { data, reload } = useLoad<{ job?: ProjectJob }>("new", (found) =>
    found?.job?.state === "working" ? 1 : 60,
  );
  // An older one can be of another plan.
  const job = data?.job?.repo === repo ? data.job : undefined;
  const busy = asked || job?.state === "working";
  const done = job?.state === "done";
  useEffect(() => {
    if (!done) return;
    call<{ repos: string[] }>("repos").then(
      ({ repos }) => onAdd(repos),
      (error) => setProblem(messageOf(error)),
    );
  }, [done, onAdd]);
  const create = async () => {
    setAsked(true);
    setProblem(undefined);
    try {
      await call("new/create", "POST", { text, owner, private: hidden });
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setAsked(false);
    }
  };
  return (
    <section>
      <h3>3. Create the project</h3>
      <div className="form plan">
        {brief && <p className="brief">{brief}</p>}
        <div>
          <h4>
            Template: {template}
            {parts.length > 0 && ` with ${parts.map(({ id }) => id).join(", ")}`}
          </h4>
          <dl className="decisions">
            {decisions.map(({ topic, choice, why }) => (
              <div key={`${topic} ${choice}`}>
                <dt>{topic}</dt>
                <dd>
                  {choice} <span className="quiet">{why}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <label>
          Owner
          <select value={owner} disabled={busy} onChange={(event) => setOwner(event.target.value)}>
            {owners.map((one) => (
              <option key={one}>{one}</option>
            ))}
          </select>
        </label>
        <label className="pick">
          <input
            type="checkbox"
            checked={hidden}
            disabled={busy}
            onChange={(event) => setHidden(event.target.checked)}
          />
          Private
        </label>
        <div>
          <p className="quiet">These commands make the project on this computer:</p>
          <pre className="commands">{commands.join("\n")}</pre>
        </div>
        <p className="quiet">
          The repo gets the project, these decisions, the files of Forge and{" "}
          {issues(stories.length)}. Read each one: an agent will work from this text, but only after
          you start it.
        </p>
        <ul className="stories">
          {stories.map((story) => (
            <li key={story.key} className="story file">
              <StoryRow story={story} />
            </li>
          ))}
        </ul>
        {(problem ?? job?.error) && <Problem text={problem ?? job?.error ?? ""} />}
        {job?.state === "working" && (
          <p className="links" role="status">
            <Icon name="running" />
            {job.steps.at(-1)}…
          </p>
        )}
        {done ? (
          <p className="done" role="status">
            <Icon name="review" />
            <span>
              {repo} is ready. <a href={`#${repo}/setup`}>See what only you can do</a>
            </span>
          </p>
        ) : (
          <button type="button" className="main" disabled={busy} onClick={create}>
            {busy ? "Creating…" : job?.state === "failed" ? "Try again" : `Create ${repo}`}
          </button>
        )}
      </div>
    </section>
  );
}
