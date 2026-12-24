import { useState } from "react";
import type { AgentChoice, AgentId } from "../agent/terminal.js";
import type { Backlog, BacklogIssue, RunLimit, StartResult } from "../github/starter.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton, Text } from "./parts.js";
import { startOn } from "./terminal.js";

type Choice = BacklogIssue & { repo: string; limit?: RunLimit | undefined };

const keyOf = ({ repo, number }: { repo: string; number: number }) => `${repo}#${number}`;
const runs = (count: number) => (count === 1 ? "1 run" : `${count} runs`);

/** Agents count in dollars, credits or steps, and these are never added up. */
function costOf(chosen: Choice[]) {
  let usd = 0;
  let credits = 0;
  let steps = 0;
  for (const { limit } of chosen) {
    if (!limit) continue;
    if ("usd" in limit) usd += limit.usd;
    else if ("credits" in limit) credits += limit.credits;
    else steps += limit.steps;
  }
  const parts = [
    usd > 0 && `$${usd.toFixed(2)}`,
    credits > 0 && `${credits} Copilot credits`,
    steps > 0 && `${steps} steps of OpenCode`,
  ];
  return parts.filter(Boolean).join(" and ");
}

/** The issues that no run has taken yet. `path` is a repo or a workspace of the server. */
export function BacklogView({ path, stories }: { path: string; stories: string }) {
  const { data, error, reload } = useLoad<Backlog>(path, () => 120);
  const [picked, setPicked] = useState<Choice[]>([]);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<StartResult[]>([]);
  const [problem, setProblem] = useState<string>();

  if (!data) return error ? <Problem text={error} retry={reload} /> : <Skeleton rows={5} />;
  const free = Math.max(0, data.parallel - data.working);
  const several = data.repos.length > 1;
  const started = results.filter((one) => !one.error);

  const pick = (choice: Choice, on: boolean) =>
    setPicked((old) => (on ? [...old, choice] : old.filter((one) => keyOf(one) !== keyOf(choice))));
  async function start() {
    setBusy(true);
    setProblem(undefined);
    try {
      // The text that was read, not the newest one. The server compares them.
      const chosen = picked.map(({ repo, number, digest }) => ({ repo, number, digest }));
      const answer = await call<{ results: StartResult[] }>("start", "POST", { stories: chosen });
      setResults(answer.results);
      setPicked([]);
      setReading(false);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
      reload();
    }
  }

  if (reading) {
    return (
      <section>
        <h3>Read before you start</h3>
        <p className="quiet">
          An agent gets this text and works from it. Start only what you understand and trust.
        </p>
        <ul className="stories reading">
          {picked.map((one) => (
            <li key={keyOf(one)} className="story more">
              <p>
                <strong>{one.title}</strong>{" "}
                <Out href={one.url}>
                  {several && one.repo}#{one.number}
                </Out>
              </p>
              <pre>{one.text}</pre>
            </li>
          ))}
        </ul>
        {problem && <Problem text={problem} />}
        <p className="cost">
          This can cost up to about <strong>{costOf(picked)}</strong> together. A run can go a
          little over its limit.
        </p>
        <div className="links">
          <button type="button" className="main" disabled={busy} onClick={start}>
            {busy ? "Starting…" : `Start ${runs(picked.length)}`}
          </button>
          <button type="button" disabled={busy} onClick={() => setReading(false)}>
            Back
          </button>
        </div>
      </section>
    );
  }
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {started.length > 0 && (
        <p className="done" role="status">
          <Icon name="review" />
          <span>
            {runs(started.length)} started. <a href={stories}>See the stories</a>
          </span>
        </p>
      )}
      {results.map(
        (one) =>
          one.error && (
            <Problem key={keyOf(one)} text={`${keyOf(one)} did not start. ${one.error}`} />
          ),
      )}
      <p className="quiet slots">
        <span className="places" aria-hidden="true">
          {Array.from({ length: data.parallel }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the places have no other name.
            <i key={i} className={i < data.working ? "taken" : undefined} />
          ))}
        </span>
        {data.working} of {runs(data.parallel)} going on.{" "}
        {free === 0 ? "Wait until one ends to start more." : `${free} more can start.`}
      </p>
      {data.repos.map(({ repo, issues, limit, error }) => {
        const ready = issues.filter(({ problem }) => !problem);
        const rest = issues.filter(({ problem }) => problem);
        const rows = (list: BacklogIssue[]) => (
          <ul className="stories">
            {list.map((issue) => {
              const choice = { ...issue, repo, limit };
              const on = picked.some((one) => keyOf(one) === keyOf(choice));
              return (
                <li key={issue.number} className="story file">
                  <input
                    type="checkbox"
                    aria-label={`Choose ${issue.title}`}
                    checked={on}
                    disabled={!!error || !!issue.problem || (!on && picked.length >= free)}
                    onChange={({ target }) => pick(choice, target.checked)}
                  />
                  <IssueRow repo={repo} issue={issue} />
                </li>
              );
            })}
          </ul>
        );
        return (
          <section key={repo}>
            {several && <h3>{repo}</h3>}
            {error && (
              <div className="note">
                <p>
                  <Text>{error}</Text>
                </p>
                <a href={`#${repo}/setup`}>Open Setup</a>
              </div>
            )}
            {!error && issues.length === 0 && (
              <p className="quiet">
                No open issue waits here.{" "}
                <Out href={`https://github.com/${repo}/issues/new/choose`}>Write one on GitHub</Out>
              </p>
            )}
            {ready.length > 0 && rows(ready)}
            {rest.length > 0 && (
              <details className="fold" open={ready.length === 0 && !error}>
                <summary>
                  <Icon name="open" />
                  {rest.length === 1 ? "1 issue is" : `${rest.length} issues are`} not ready
                </summary>
                {rows(rest)}
              </details>
            )}
          </section>
        );
      })}
      {picked.length > 0 && (
        <div className="bar">
          <span>
            {picked.length} chosen, up to about {costOf(picked)}
          </span>
          <button type="button" className="main" onClick={() => setReading(true)}>
            Read and start
          </button>
        </div>
      )}
    </>
  );
}

function IssueRow({ repo, issue }: { repo: string; issue: BacklogIssue }) {
  const { number, title, url, criteria, problem, stopped } = issue;
  const count = criteria.length === 1 ? "1 criterion" : `${criteria.length} criteria`;
  return (
    <details>
      <summary>
        <span className="title">{title}</span>
        <span className={problem ? "check" : stopped ? "check" : "quiet"}>
          {problem ? "Not ready" : stopped ? "Stopped before" : count}
        </span>
        <Icon name="open" />
      </summary>
      <div className="more">
        {problem && <pre>{problem}</pre>}
        <ul className="criteria">
          {criteria.map(({ id, text }) => (
            <li key={id}>
              <p>
                <strong>{id}</strong> {text}
              </p>
            </li>
          ))}
        </ul>
        <div className="links">
          <Out href={url}>Issue #{number}</Out>
          <Refine repo={repo} number={number} />
        </div>
      </div>
    </details>
  );
}

/** Opens a plan for one issue, and starts the agent of the person on it. */
function Refine({ repo, number }: { repo: string; number: number }) {
  const [agents, setAgents] = useState<AgentChoice[]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const open = async (agent?: AgentId) => {
    const { id } = await call<{ id: number }>(`repos/${repo}/issues/${number}/refine`, "POST");
    if (agent) startOn(`${repo}/${id}`, agent);
    location.hash = `${repo}/plan/${id}`;
  };
  const choose = () =>
    run(async () => {
      const found = (await call<{ agents: AgentChoice[] }>("agents")).agents;
      const installed = found.filter((one) => one.installed);
      // Without an agent, the plan says how to install one.
      if (installed.length > 1) setAgents(installed);
      else await open(installed[0]?.id);
    });
  return (
    <>
      {agents ? (
        agents.map(({ id, name }) => (
          <button key={id} type="button" disabled={busy} onClick={() => run(() => open(id))}>
            Refine with {name}
          </button>
        ))
      ) : (
        <button type="button" disabled={busy} onClick={choose}>
          Refine
        </button>
      )}
      {problem && <Problem text={problem} />}
    </>
  );
}
