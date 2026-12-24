import { type FormEvent, useState } from "react";
import type { Settings } from "../../../../src/github/setup.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Group, Input, Select, TextArea } from "../components/form.js";
import { Code, Loading, Page, PageHeader, Problem, Section } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { type Repos, setRepos } from "../lists.js";

export function SettingsPage({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Settings>(`repos/${repo}/settings`);
  return (
    <Page>
      <PageHeader
        title="Settings"
        intro={
          data && (
            <>
              {data.exists
                ? "These are the values of "
                : "There is no file yet, so these are the defaults of "}
              <Code>forge.yml</Code> in <Code>{data.base.branch}</Code>. A change goes into a pull
              request.
            </>
          )
        }
      />
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading forge.yml</Loading>}
      {data && <Form key={data.base.sha} repo={repo} settings={data} />}
      <Remove repo={repo} />
    </Page>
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
  opencode: {
    name: "OpenCode",
    limits: [{ key: "max_steps", label: "Steps of the agent", min: "1", step: "1" }, MINUTES],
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
  const { base, values } = settings;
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
    <form className="mt-7 grid max-w-[760px] gap-8" onSubmit={submit}>
      <Group title="Agent">
        <div className="grid grid-cols-2 gap-4 @max-md:grid-cols-1">
          <Field label="Program">
            <Select
              value={runtime}
              onChange={(event) => setRuntime(event.target.value as Agent["runtime"])}
            >
              {Object.entries(AGENTS).map(([key, other]) => (
                <option key={key} value={key}>
                  {other.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Model of ${name}`}>
            <Input
              value={draft.model}
              onChange={(event) => change("model", event.target.value)}
              spellCheck={false}
              required
            />
          </Field>
        </div>
      </Group>
      <Group title="Limits of one run">
        <div className="grid grid-cols-3 gap-4 @max-md:grid-cols-1">
          {limits.map(({ key, label, min, step }) => (
            <Field key={key} label={label}>
              <Input
                type="number"
                min={min}
                step={step}
                value={draft[key]}
                onChange={(event) => change(key, event.target.value)}
                required
              />
            </Field>
          ))}
        </div>
      </Group>
      <Group title="Commands and files">
        {COMMANDS.map(([key, name]) => (
          <Field key={key} label={name}>
            <Input
              className="font-mono text-[13px]"
              value={commands[key]}
              onChange={(event) => setCommands({ ...commands, [key]: event.target.value })}
              spellCheck={false}
              required
            />
          </Field>
        ))}
        <Field label="JUnit files, one on each line">
          <TextArea
            rows={Math.max(2, files.length)}
            value={junit}
            onChange={(event) => setJunit(event.target.value)}
            required
          />
        </Field>
      </Group>
      <div>
        {error && <Problem text={error} />}
        {pull ? (
          <PullDone pull={pull} />
        ) : (
          <Button type="submit" variant="main" disabled={busy || !changed}>
            {busy ? "Opening" : changed ? "Open a pull request" : "Nothing changed"}
          </Button>
        )}
      </div>
    </form>
  );
}

function Remove({ repo }: { repo: string }) {
  const [problem, setProblem] = useState<string>();
  const remove = async () => {
    try {
      const answer = await call<Repos>(`repos/${repo}`, "DELETE");
      location.hash = "#/";
      await setRepos(answer);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  return (
    <Section title="Remove from this page" className="mt-12 border-t border-line pt-6">
      <p className="mb-4 text-quiet">
        The repo leaves this list and its group. Nothing changes on GitHub, and you can add it
        again.
      </p>
      {problem && <Problem text={problem} />}
      <Button onClick={remove}>Remove from list</Button>
    </Section>
  );
}
