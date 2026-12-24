import { useState } from "react";
import type { Unapproved } from "../github/autopilot.js";
import type { AutopilotState } from "../server/app.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem, Text } from "./parts.js";

type Choice = { goal: string; max_per_day: number; max_open_pulls: number };

/** Lets the service start the next story of a goal, and says why it does not. */
export function AutopilotView({ repo }: { repo: string }) {
  const path = `repos/${repo}/autopilot`;
  const { data, error, reload } = useLoad<AutopilotState>(path, () => 120);
  const [choice, setChoice] = useState<Choice>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!data) return error ? <Problem text={error} retry={reload} /> : null;

  const { settings, goals, service, next, why, stopped, unapproved = [] } = data;
  const send = async (method: string, body?: unknown, place = path) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(place, method, body);
      setChoice(undefined);
    } catch (reason) {
      setProblem(messageOf(reason));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const now: Choice = settings
    ? {
        goal: settings.goal,
        max_per_day: settings.max_per_day,
        max_open_pulls: settings.max_open_pulls,
      }
    : { goal: goals[0] ?? "", max_per_day: 10, max_open_pulls: 2 };
  return (
    <section className="apart">
      <div className="heading">
        <h3>Start stories automatically</h3>
        {!choice && (
          <span className="links">
            {stopped && (
              <button type="button" disabled={busy} onClick={() => send("PUT", now)}>
                Start again
              </button>
            )}
            {(settings || goals.length > 0) && (
              <button type="button" disabled={busy} onClick={() => setChoice(now)}>
                {settings ? "Change" : "Set up"}
              </button>
            )}
            {settings && (
              <button type="button" disabled={busy} onClick={() => send("DELETE")}>
                Switch off
              </button>
            )}
          </span>
        )}
      </div>
      {!settings && !choice && (
        <p className="quiet">
          {goals.length > 0
            ? "Off. You start each story."
            : "Off. It works on the stories of a sprint, and this repo has no open one."}
        </p>
      )}
      {choice && (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            send("PUT", choice);
          }}
        >
          <label>
            Sprint
            <select
              value={choice.goal}
              onChange={({ target }) => setChoice({ ...choice, goal: target.value })}
            >
              {[...new Set([choice.goal, ...goals])].map((goal) => (
                <option key={goal}>{goal}</option>
              ))}
            </select>
          </label>
          <label>
            Most for 24 hours, in dollars (in credits with Copilot)
            <input
              type="number"
              min={0.01}
              max={10_000}
              step="any"
              required
              value={choice.max_per_day || ""}
              onChange={({ target }) =>
                setChoice({ ...choice, max_per_day: target.valueAsNumber || 0 })
              }
            />
          </label>
          <label>
            Most open pull requests of Forge
            <input
              type="number"
              min={1}
              max={50}
              required
              value={choice.max_open_pulls || ""}
              onChange={({ target }) =>
                setChoice({ ...choice, max_open_pulls: target.valueAsNumber || 0 })
              }
            />
          </label>
          <p className="quiet">
            Runs then cost money without asking you. It starts one story after the other, and stops
            after two failed runs in a row. It never merges.
          </p>
          <p className="links">
            <button type="submit" className="main" disabled={busy}>
              Switch on
            </button>
            <button type="button" onClick={() => setChoice(undefined)}>
              Cancel
            </button>
          </p>
        </form>
      )}
      {(problem ?? data.error ?? error) && <Problem text={problem ?? data.error ?? error ?? ""} />}
      {settings && !choice && (
        <>
          {!service && (
            <p className="note">
              <span>The service does not run, so nothing starts.</span>
              <a href="#daemon">Open Background</a>
            </p>
          )}
          <p role="status">
            <strong>{settings.goal}.</strong>{" "}
            {next ? (
              <>
                Next: #{next.number} {next.title}
              </>
            ) : (
              <Text>{why ?? ""}</Text>
            )}
          </p>
        </>
      )}
      {unapproved.length > 0 && !choice && (
        <>
          <p className="quiet">These are from people without write access, so they wait for you.</p>
          <ul className="stories">
            {unapproved.map((one) => (
              <Waiting
                key={`${one.number} ${one.digest}`}
                story={one}
                busy={busy}
                approve={() =>
                  send("POST", { number: one.number, digest: one.digest }, `${path}/approve`)
                }
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

type WaitingProps = { story: Unapproved; busy: boolean; approve: () => void };
const Waiting = ({ story: { number, title, author, text, url }, busy, approve }: WaitingProps) => (
  <li className="story file">
    <details>
      <summary>
        <span className="title">{title}</span>
        <span className="check">From {author}</span>
        <Icon name="open" />
      </summary>
      <div className="more">
        <pre>{text}</pre>
        <p className="links">
          <Out href={url}>Issue #{number}</Out>
          <button type="button" disabled={busy} onClick={approve}>
            Approve this text
          </button>
        </p>
      </div>
    </details>
  </li>
);
