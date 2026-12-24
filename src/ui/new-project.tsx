import { useEffect, useState } from "react";
import type { ProjectJob, ProjectReview } from "../server/new-project.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem, Text } from "./parts.js";
import { issues, PlanDesk, StoryRow } from "./plan.js";
import { PlanStack } from "./stack.js";

/** The name that the server has for a project without a repo. */
const DRAFT = "-/new";

type Props = { onAdd: (repos: string[]) => void };

export const NewProject = ({ onAdd, plan }: Props & { plan: string | undefined }) => (
  <>
    <div className="heading">
      <h2>New project</h2>
    </div>
    <p className="quiet">
      Tell your agent what you want to build. Nothing is created until you have read the plan and
      say yes.
    </p>
    <PlanStack
      repo={DRAFT}
      chosen={plan}
      link={(id) => `project/${id}`}
      suggest={(count) => `Project ${count}`}
    >
      {({ id }) => (
        <PlanDesk<ProjectReview> place={`${DRAFT}/${id}`} check="new/check" prompt="new-prompt">
          {(review, text) => <Create review={review} text={text} plan={id} onAdd={onAdd} />}
        </PlanDesk>
      )}
    </PlanStack>
    <Templates />
  </>
);

type Choice = {
  id: string;
  name: string;
  description: string;
  commands: string[];
  /** The template that this one extends. */
  parent?: string;
  sha?: string;
  problem?: string;
};

function Templates() {
  const { data, error, reload } = useLoad<{ templates: Choice[] }>("new/templates", () => 60);
  const [repo, setRepo] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const change = async (method: "PUT" | "DELETE", name: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`new/templates/${name.split("/").map(encodeURIComponent).join("/")}`, method);
      if (method === "PUT") setRepo("");
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <div className="heading">
        <h3>Templates</h3>
        <a href="#template">Write one with your agent</a>
      </div>
      <ul className="stories">
        {data?.templates.map(({ id, name, description, commands, parent, sha, problem }) => (
          <li key={id} className="story file template">
            <h4>
              {name} <span className="quiet">{id}</span>
            </h4>
            {problem ? <Problem text={problem} /> : <p>{description}</p>}
            {parent && <p className="quiet">Extends {parent}.</p>}
            {sha && (
              <>
                <p className="quiet">Commit {sha.slice(0, 10)}. A new project runs:</p>
                <pre className="commands">{commands.join("\n")}</pre>
                <p className="links">
                  <button type="button" disabled={busy} onClick={() => change("PUT", id)}>
                    Take the newest commit
                  </button>
                  <button type="button" disabled={busy} onClick={() => change("DELETE", id)}>
                    Remove
                  </button>
                </p>
              </>
            )}
          </li>
        ))}
      </ul>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          change("PUT", repo.trim());
        }}
      >
        <label>
          Repo of your own template
          <input
            value={repo}
            required
            placeholder="owner/name"
            pattern="\\s*[\\w.\\-]+/[\\w.\\-]+\\s*"
            onChange={(event) => setRepo(event.target.value)}
          />
        </label>
        <p className="quiet">
          It needs a file forge-template.yml with "name", "description", and "extends" or
          "commands". Add it before you start the agent, so that the agent knows it.
        </p>
        {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
        <button type="submit" disabled={busy}>
          {busy ? "Working…" : "Add the template"}
        </button>
      </form>
    </section>
  );
}

/** First what holds for ever. The person agrees to these by creating the project. */
export const Restrictions = ({
  all,
}: {
  /** `part` is for one that only some projects have. */
  all: (ProjectReview["repos"][number]["restrictions"][number] & { part?: string })[];
}) => (
  <>
    <p>These restrictions hold for every later change:</p>
    <ul className="restrictions">
      {all.map(({ id, rule, why, checks, part }) => (
        <li key={id}>
          <p>
            <Text>{rule}</Text>
          </p>
          <p className="quiet">
            {part && `With the part ${part}. `}
            {why && `${why} `}
            {checks ? "Forge checks it in every pull request." : "You check it in the review."}
          </p>
        </li>
      ))}
    </ul>
  </>
);

export const Servers = ({
  all,
  intro = "Agents that a person starts in this repo get these MCP servers. Runs in CI get none:",
}: {
  all: ProjectReview["repos"][number]["mcp"];
  intro?: string;
}) =>
  all.length > 0 && (
    <>
      <p>{intro}</p>
      <ul className="restrictions">
        {all.map((one) => {
          const names = "url" in one ? [one.token].filter(Boolean) : one.env;
          return (
            <li key={one.id}>
              <p>
                {one.id}: {one.description}
              </p>
              <p className="quiet">
                <code>{"url" in one ? one.url : one.command}</code>
                {names.length > 0 && ` with your ${names.join(", ")}`}
              </p>
            </li>
          );
        })}
      </ul>
    </>
  );

type CreateProps = Props & { review: ProjectReview; text: string; plan: number };

function Create({ review, text, plan, onAdd }: CreateProps) {
  const { name, owners, repos, stories, brief, decisions } = review;
  const several = repos.length > 1;
  const [owner, setOwner] = useState(owners[0] ?? "");
  const [hidden, setHidden] = useState(true);
  const [problem, setProblem] = useState<string>();
  const [asked, setAsked] = useState(false);
  const repo = `${owner}/${name}`;
  const { data, reload } = useLoad<{ job?: ProjectJob }>("new", (found) =>
    found?.job?.state === "working" ? 1 : 60,
  );
  // An older one can be of another plan.
  const job = data?.job && `${data.job.owner}/${data.job.name}` === repo ? data.job : undefined;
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
      await call("new/create", "POST", { text, owner, private: hidden, plan });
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
        {repos.map((one) => (
          <div key={one.name} className="new-repo">
            <h4>
              {one.name}: {one.template}
              {one.parts.length > 0 && ` with ${one.parts.map(({ id }) => id).join(", ")}`}
            </h4>
            {one.from && (
              <p>
                <Icon name="stopped" /> This template is not from Forge. It is from {one.from.repo}{" "}
                at {one.from.sha.slice(0, 10)}. Its commands and tests can do on this computer all
                that you can do. Go on only when you trust it.
              </p>
            )}
            <Restrictions all={one.restrictions} />
            <Servers all={one.mcp} />
            <p className="quiet">These commands make it on this computer:</p>
            <pre className="commands">{one.commands.join("\n")}</pre>
          </div>
        ))}
        <p className="quiet">
          {several
            ? "Each repo gets its project, these decisions and the files of Forge, and they go in the workspace " +
              name +
              ". Together they get"
            : "The repo gets the project, these decisions, the files of Forge and"}{" "}
          {issues(stories.length)}. Read each one: an agent will work from this text, but only after
          you start it.
        </p>
        <ul className="stories">
          {stories.map((story) => (
            <li key={story.key} className="story file">
              {several && <p className="quiet of-repo">{story.repo}</p>}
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
              {repo} is ready. See what only you can do:{" "}
              {job.repos.map((one, i) => (
                <span key={one}>
                  {i > 0 && ", "}
                  <a href={`../#/w/${one}/health`}>{one}</a>
                </span>
              ))}
            </span>
          </p>
        ) : (
          <button type="button" className="main" disabled={busy} onClick={create}>
            {busy
              ? "Creating…"
              : job?.state === "failed"
                ? "Try again"
                : several
                  ? `Create ${repos.length} repos`
                  : `Create ${repo}`}
          </button>
        )}
      </div>
    </section>
  );
}
