import { useState } from "react";
import type { TerminalState } from "../agent/terminal.js";
import type { TemplateReview } from "../server/template-maker.js";
import { call, messageOf, useLoad } from "./api.js";
import { WrittenFiles } from "./files.js";
import { Restrictions, Servers } from "./new-project.js";
import { Icon, Problem } from "./parts.js";
import { PlanStack } from "./stack.js";
import { AgentView } from "./terminal.js";

/** The name that the server has for the templates that are not in a repo yet. */
const TEMPLATE = "-/template";

export const NewTemplate = ({ plan }: { plan: string | undefined }) => (
  <>
    <div className="heading">
      <h2>New template</h2>
    </div>
    <p className="quiet">
      Tell your agent how your projects start: the stack, the tools, and what must always hold.
      Nothing is created until you have read the result and say yes.
    </p>
    <PlanStack
      repo={TEMPLATE}
      chosen={plan}
      link={(id) => `template/${id}`}
      suggest={(count) => `Template ${count}`}
      noun="template"
    >
      {({ id }) => <Desk plan={id} />}
    </PlanStack>
  </>
);

function Desk({ plan }: { plan: number }) {
  const place = `${TEMPLATE}/${plan}`;
  const agent = useLoad<TerminalState>(`plans/${place}/agent`, () => 2);
  const [review, setReview] = useState<TemplateReview>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      setReview(await call<TemplateReview>("new/template/check", "POST", { plan }));
    } catch (error) {
      setReview(undefined);
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="desk">
      <section>
        <h3>1. Write it with your agent</h3>
        <AgentView place={place} state={agent} />
        {agent.data && <WrittenFiles place={place} written={agent.data.written} />}
      </section>
      <div>
        <section>
          <h3>2. Check the template</h3>
          <div className="form">
            <p className="quiet">
              Forge puts the files together with each part, and looks if they keep the restrictions.
              It runs nothing. The first project that you make from it runs its commands and tests.
            </p>
            {problem && <Problem text={problem} />}
            <button
              type="button"
              className={review ? undefined : "main"}
              disabled={busy}
              onClick={check}
            >
              {busy ? "Checking…" : "Check the template"}
            </button>
          </div>
        </section>
        {review && <Create key={review.id} review={review} plan={plan} />}
      </div>
    </div>
  );
}

function Create({ review, plan }: { review: TemplateReview; plan: number }) {
  const { id, name, description, parent, commands, restrictions, parts, mcp, files } = review;
  const [owner, setOwner] = useState(review.owners[0] ?? "");
  const [repo, setRepo] = useState(`${slug(name)}-template`);
  const [hidden, setHidden] = useState(true);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const input = { id, plan, owner, name: repo, private: hidden };
      setDone((await call<{ repo: string }>("new/template/create", "POST", input)).repo);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const isFixed = busy || done !== undefined;
  return (
    <section>
      <h3>3. Create its repo</h3>
      <div className="form">
        <h4>{name}</h4>
        <p>{description}</p>
        {parent && <p className="quiet">It extends {parent}. This is what both have together:</p>}
        <Restrictions all={restrictions} />
        {parts.length > 0 && (
          <>
            <p>A plan can choose these parts:</p>
            <ul className="restrictions">
              {parts.map((one) => (
                <li key={one.id}>
                  <p>
                    {one.id}: {one.description}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
        <Servers all={mcp} intro="A plan can choose these MCP servers for the agents of people:" />
        <p className="quiet">Each new project runs these commands on the computer of its person:</p>
        <pre className="commands">{commands.join("\n")}</pre>
        <details className="fold">
          <summary>
            <Icon name="open" />
            Files of this template ({files.length})
          </summary>
          <pre className="commands">{files.join("\n")}</pre>
        </details>
        <label>
          Owner
          <select
            value={owner}
            disabled={isFixed}
            onChange={(event) => setOwner(event.target.value)}
          >
            {review.owners.map((one) => (
              <option key={one}>{one}</option>
            ))}
          </select>
        </label>
        <label>
          Name of the repo
          <input
            value={repo}
            disabled={isFixed}
            onChange={(event) => setRepo(event.target.value)}
          />
        </label>
        <label className="pick">
          <input
            type="checkbox"
            checked={hidden}
            disabled={isFixed}
            onChange={(event) => setHidden(event.target.checked)}
          />
          Private
        </label>
        {problem && <Problem text={problem} />}
        {done ? (
          <p className="done" role="status">
            <Icon name="review" />
            <span>
              {done} is in the list of templates. <a href="#project">Start a project</a>
            </span>
          </p>
        ) : (
          <button type="button" className="main" disabled={busy || !repo} onClick={create}>
            {busy ? "Creating…" : `Create ${owner}/${repo}`}
          </button>
        )}
      </div>
    </section>
  );
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "my";
