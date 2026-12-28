import { type FormEvent, useState } from "react";
import type { Settings, Setup } from "../../../../src/github/setup.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input, Select, TextArea } from "../components/form.js";
import { Code, Fold, Loading, Page, PageHeader, Problem, Section } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { type Repos, setRepos } from "../lists.js";
import { AGENTS, AgentFields, textsOf } from "./agent-fields.js";

export function SettingsPage({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Settings>(`repos/${repo}/settings`);
  return (
    <Page>
      <PageHeader
        title="Agent"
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
const COMMANDS = [
  ["install", "Install"],
  ["test", "Test"],
  ["screenshots", "Folder with screenshots"],
] as const;

const linesOf = (text: string) => text.split("\n").flatMap((line) => line.trim() || []);

function Form({ repo, settings }: { repo: string; settings: Settings }) {
  const { base, guide, modelsChecked, values } = settings;
  const { agent, app } = values;
  const [runtime, setRuntime] = useState(agent.runtime);
  // One for each agent, so nothing is lost when a person looks at the other one.
  const [drafts, setDrafts] = useState(() => {
    const { timeout_minutes } = agent;
    const all = [...settings.agents.map((other) => ({ ...other, timeout_minutes })), agent];
    return Object.fromEntries(all.map((one) => [one.runtime, textsOf(one)]));
  });
  const draft = drafts[runtime] ?? {};
  const change = (some: Record<string, string>) =>
    setDrafts({ ...drafts, [runtime]: { ...draft, ...some } });
  const { limits } = AGENTS[runtime];
  const [commands, setCommands] = useState({
    install: app.install,
    test: app.test,
    screenshots: app.screenshots,
  });
  const [junit, setJunit] = useState([app.junit].flat().join("\n"));
  const [checks, setChecks] = useState(app.checks.join("\n"));
  const [advanced, setAdvanced] = useState(false);
  const { busy, pull, error, send } = useSend(`repos/${repo}/settings`);

  const files = linesOf(junit);
  // One file stays one text, and a list stays a list.
  const one = files.length === 1 && !Array.isArray(app.junit) ? files[0] : undefined;
  const next = {
    agent: {
      runtime,
      model: draft.model,
      ...(draft.effort && { effort: draft.effort }),
      ...Object.fromEntries(limits.map(({ key }) => [key, Number(draft[key])])),
    },
    app: { ...commands, junit: one ?? files, checks: linesOf(checks) },
  };
  const changed =
    runtime !== agent.runtime ||
    draft.model !== agent.model ||
    (draft.effort ?? "") !== (textsOf(agent).effort ?? "") ||
    limits.some(({ key }) => Number(draft[key]) !== Number(textsOf(agent)[key])) ||
    COMMANDS.some(([key]) => commands[key] !== app[key]) ||
    JSON.stringify(next.app.junit) !== JSON.stringify(app.junit) ||
    JSON.stringify(next.app.checks) !== JSON.stringify(app.checks);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send({ base, values: next });
  };
  return (
    <form className="mt-7 grid max-w-[760px] gap-8" onSubmit={submit}>
      <Field label="Program" className="max-w-[372px]">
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
      <AgentFields
        runtime={runtime}
        guide={guide[runtime]}
        modelsChecked={modelsChecked}
        draft={draft}
        onChange={change}
      />
      <Fold
        title={<span className="type-section">Advanced: commands and files</span>}
        className="border-y border-line"
        onToggle={(event) => event.currentTarget.open && setAdvanced(true)}
      >
        <div className="grid gap-4 pt-2">
          {advanced && (
            <Found
              repo={repo}
              branch={base.branch}
              isSame={(found) =>
                found.install === commands.install &&
                found.test === commands.test &&
                [found.junit].flat().join() === files.join()
              }
              onUse={(found) => {
                setCommands({ ...commands, install: found.install, test: found.test });
                setJunit([found.junit].flat().join("\n"));
              }}
            />
          )}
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
          <Field label="Checks after the tests, such as a build, one on each line">
            <TextArea
              rows={Math.max(2, app.checks.length)}
              value={checks}
              onChange={(event) => setChecks(event.target.value)}
              spellCheck={false}
            />
          </Field>
        </div>
      </Fold>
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

type FoundProps = {
  repo: string;
  branch: string;
  isSame: (app: Setup["app"]) => boolean;
  onUse: (app: Setup["app"]) => void;
};

/** Offers the commands that Forge finds in the files of the repo. */
function Found({ repo, branch, isSame, onUse }: FoundProps) {
  const path = `repos/${repo}/setup?work=${encodeURIComponent(branch)}`;
  const { data, error } = useLoad<Setup>(path);
  // Without an answer, a person still writes the commands.
  if (error) return null;
  if (!data) return <Loading>Looking for your commands</Loading>;
  return (
    <div className="flex items-center justify-between gap-6 bg-soft px-4 py-3 @max-md:flex-col @max-md:items-start">
      <p className="min-w-0 wrap-anywhere">{data.found.join(". ")}</p>
      {isSame(data.app) ? (
        <span className="flex-none text-quiet">You use these</span>
      ) : (
        <Button onClick={() => onUse(data.app)}>Use these commands</Button>
      )}
    </div>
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
