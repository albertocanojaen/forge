import { type FormEvent, useState } from "react";
import type { Settings } from "../github/setup.js";
import { useLoad } from "./api.js";
import { Problem, Skeleton } from "./parts.js";
import { PullDone, useSend } from "./setup.js";

export function SettingsView({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Settings>(`repos/${repo}/settings`);
  return (
    <section>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && <Form key={data.base.sha} repo={repo} settings={data} />}
    </section>
  );
}

const LIMITS = [
  ["max_usd", "US dollars", "0.01"],
  ["max_turns", "Turns of the agent", "1"],
  ["timeout_minutes", "Minutes", "1"],
] as const;
const COMMANDS = [
  ["install", "Install"],
  ["test", "Test"],
  ["screenshots", "Folder with screenshots"],
] as const;

function Form({ repo, settings }: { repo: string; settings: Settings }) {
  const { base, exists, values } = settings;
  const { agent, app } = values;
  const [limits, setLimits] = useState({
    max_usd: String(agent.max_usd),
    max_turns: String(agent.max_turns),
    timeout_minutes: String(agent.timeout_minutes),
  });
  const [model, setModel] = useState(agent.model);
  const [commands, setCommands] = useState({
    install: app.install,
    test: app.test,
    screenshots: app.screenshots,
  });
  const [junit, setJunit] = useState([app.junit].flat().join("\n"));
  const { busy, pull, error, send } = useSend(`repos/${repo}/settings`);

  const files = junit.split("\n").flatMap((line) => line.trim() || []);
  // One file stays one text, and a list stays a list.
  const one = files.length === 1 && !Array.isArray(app.junit) ? files[0] : undefined;
  const next = {
    agent: {
      model,
      max_usd: Number(limits.max_usd),
      max_turns: Number(limits.max_turns),
      timeout_minutes: Number(limits.timeout_minutes),
    },
    app: { ...commands, junit: one ?? files },
  };
  const changed =
    [...LIMITS].some(([key]) => next.agent[key] !== agent[key]) ||
    model !== agent.model ||
    COMMANDS.some(([key]) => commands[key] !== app[key]) ||
    JSON.stringify(next.app.junit) !== JSON.stringify(app.junit);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send({ base, values: next });
  };
  return (
    <form className="form" onSubmit={submit}>
      <p className="quiet">
        {exists
          ? "These are the values of "
          : "There is no file yet, so these are the defaults of "}
        <code>forge.yml</code> in <code>{base.branch}</code>. A change goes into a pull request.
      </p>
      <fieldset>
        <legend>Agent</legend>
        <label>
          Model of Claude Code
          <input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            spellCheck={false}
            required
          />
        </label>
      </fieldset>
      <fieldset className="row">
        <legend>Limits of one run</legend>
        {LIMITS.map(([key, name, step]) => (
          <label key={key}>
            {name}
            <input
              type="number"
              min={step}
              step={step}
              value={limits[key]}
              onChange={(event) => setLimits({ ...limits, [key]: event.target.value })}
              required
            />
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Commands and files</legend>
        {COMMANDS.map(([key, name]) => (
          <label key={key}>
            {name}
            <input
              className="code"
              value={commands[key]}
              onChange={(event) => setCommands({ ...commands, [key]: event.target.value })}
              spellCheck={false}
              required
            />
          </label>
        ))}
        <label>
          JUnit files, one on each line
          <textarea
            className="code"
            rows={Math.max(2, files.length)}
            value={junit}
            onChange={(event) => setJunit(event.target.value)}
            spellCheck={false}
            required
          />
        </label>
      </fieldset>
      {error && <Problem text={error} />}
      {pull && <PullDone pull={pull} />}
      {!pull && (
        <button type="submit" className="main" disabled={busy || !changed}>
          {busy ? "Opening…" : changed ? "Open a pull request" : "Nothing changed"}
        </button>
      )}
    </form>
  );
}
