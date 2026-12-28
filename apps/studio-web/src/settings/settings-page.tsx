import { type FormEvent, useState } from "react";
import type { Settings, Setup } from "../../../../src/github/setup.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Field, Input, Select, TextArea } from "../components/form.js";
import { Code, Fold, Loading, Page, PageHeader, Problem } from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { AGENTS, AgentFields, textsOf } from "./agent-fields.js";

export function SettingsPage({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<Settings>(`repos/${repo}/settings`);
  /** Another number makes the form again, with the values of the file. */
  const [turn, setTurn] = useState(0);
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
      {!data && !error && (
        <Loading shape="form" count={4}>
          Reading forge.yml
        </Loading>
      )}
      {data && (
        <Form
          key={`${data.base.sha} ${turn}`}
          repo={repo}
          settings={data}
          onDiscard={() => setTurn(turn + 1)}
        />
      )}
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

type FormProps = { repo: string; settings: Settings; onDiscard: () => void };

function Form({ repo, settings, onDiscard }: FormProps) {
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
      {pull ? (
        <div>
          <PullDone pull={pull} />
        </div>
      ) : changed ? (
        <section
          aria-label="Your changes"
          className="sticky bottom-0 z-1 border-t border-ink bg-bg py-4"
        >
          {error && <Problem text={error} />}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>You changed something. A pull request takes it to the repo.</span>
            <span className="flex gap-2">
              <Button disabled={busy} onClick={onDiscard}>
                Discard
              </Button>
              <Button type="submit" variant="main" busy={busy}>
                {busy ? "Opening" : "Open a pull request"}
              </Button>
            </span>
          </div>
        </section>
      ) : (
        <div>
          <Button type="submit" variant="main" disabled>
            Nothing changed
          </Button>
        </div>
      )}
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
  if (!data)
    return (
      <Loading shape="text" count={1}>
        Looking for your commands
      </Loading>
    );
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
