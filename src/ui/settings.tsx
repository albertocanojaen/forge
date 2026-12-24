import { type FormEvent, useState } from "react";
import type { Settings } from "../github/setup.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton } from "./parts.js";

type Pull = { number: number; url: string };

const PullDone = ({ pull }: { pull: Pull }) => (
  <p className="done" role="status">
    <Icon name="review" />
    <span>
      <Out href={pull.url}>Pull request #{pull.number}</Out> is open. It counts after you merge it.
    </span>
  </p>
);

/** Sends one request that opens a pull request. */
function useSend(path: string) {
  const [state, setState] = useState<{ busy?: boolean; pull?: Pull; error?: string }>({});
  const send = async (body: unknown) => {
    setState({ busy: true });
    try {
      setState({ pull: await call<Pull>(path, "POST", body) });
    } catch (error) {
      setState({ error: messageOf(error) });
    }
  };
  return { ...state, send };
}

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

type Agent = Settings["values"]["agent"];
const MINUTES = { key: "timeout_minutes", label: "Minutes", min: "1", step: "1" };
const AGENTS: Record<Agent["runtime"], { name: string; limits: (typeof MINUTES)[] }> = {
  "claude-code": {
    name: "Claude Code",
    limits: [
      { key: "max_usd", label: "US dollars", min: "0.01", step: "0.01" },
      { key: "max_turns", label: "Turns of the agent", min: "1", step: "1" },
      MINUTES,
    ],
  },
  copilot: {
    name: "GitHub Copilot",
    limits: [
      { key: "max_credits", label: "AI credits, each $0.01", min: "30", step: "1" },
      MINUTES,
    ],
  },
};
/** As text, so that a field can be empty while a person types. */
const textsOf = (agent: Agent): Record<string, string> =>
  Object.fromEntries(Object.entries(agent).map(([key, value]) => [key, String(value)]));
const COMMANDS = [
  ["install", "Install"],
  ["test", "Test"],
  ["screenshots", "Folder with screenshots"],
] as const;

function Form({ repo, settings }: { repo: string; settings: Settings }) {
  const { base, exists, values } = settings;
  const { agent, app } = values;
  const [runtime, setRuntime] = useState(agent.runtime);
  // One for each agent, so nothing is lost when a person looks at the other one.
  const [drafts, setDrafts] = useState(() => {
    const { timeout_minutes } = agent;
    const all = [...settings.agents.map((other) => ({ ...other, timeout_minutes })), agent];
    return Object.fromEntries(all.map((one) => [one.runtime, textsOf(one)]));
  });
  const draft = drafts[runtime] ?? {};
  const change = (key: string, value: string) =>
    setDrafts({ ...drafts, [runtime]: { ...draft, [key]: value } });
  const { name, limits } = AGENTS[runtime];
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
      runtime,
      model: draft.model,
      ...Object.fromEntries(limits.map(({ key }) => [key, Number(draft[key])])),
    },
    app: { ...commands, junit: one ?? files },
  };
  const changed =
    runtime !== agent.runtime ||
    draft.model !== agent.model ||
    limits.some(({ key }) => Number(draft[key]) !== Number(textsOf(agent)[key])) ||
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
          Program
          <select
            value={runtime}
            onChange={(event) => setRuntime(event.target.value as Agent["runtime"])}
          >
            {Object.entries(AGENTS).map(([key, other]) => (
              <option key={key} value={key}>
                {other.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model of {name}
          <input
            value={draft.model}
            onChange={(event) => change("model", event.target.value)}
            spellCheck={false}
            required
          />
        </label>
      </fieldset>
      <fieldset className="row">
        <legend>Limits of one run</legend>
        {limits.map(({ key, label, min, step }) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={min}
              step={step}
              value={draft[key]}
              onChange={(event) => change(key, event.target.value)}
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
