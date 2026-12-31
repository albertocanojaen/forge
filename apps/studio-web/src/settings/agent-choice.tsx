import { useState } from "react";
import type { AgentChoices, Settings } from "../../../../src/github/setup.js";
import { Choice, Field, Group, Select } from "../components/form.js";
import { Fold } from "../components/parts.js";
import { AGENTS, AgentFields, textsOf } from "./agent-fields.js";

export type Agent = Settings["values"]["agent"];
type Runtime = Agent["runtime"];
type Drafts = Record<string, Record<string, string>>;

const NAMES = Object.keys(AGENTS) as Runtime[];

/** What the server checks and `forge.yml` gets. */
const chosen = (runtime: Runtime, draft: Drafts[string] = {}) => ({
  runtime,
  model: draft.model,
  ...(draft.effort && { effort: draft.effort }),
  ...Object.fromEntries(AGENTS[runtime].limits.map(({ key }) => [key, Number(draft[key])])),
});

/** What a person chooses while the form is open: the default agent, and `others` for some stories. */
export function useAgent(agents: Agent[], agent: Agent, others: Agent[] = []) {
  const [runtime, setDefault] = useState(agent.runtime);
  const [allowed, setAllowed] = useState<Runtime[]>(others.map((one) => one.runtime));
  // One for each agent, so nothing is lost when a person looks at the other one.
  const [drafts, setDrafts] = useState<Drafts>(() => {
    const { timeout_minutes } = agent;
    const all = [...agents.map((other) => ({ ...other, timeout_minutes })), ...others, agent];
    return Object.fromEntries(all.map((one) => [one.runtime, textsOf(one)]));
  });
  const value = chosen(runtime, drafts[runtime]);
  const otherValues = NAMES.filter((name) => name !== runtime && allowed.includes(name)).map(
    (name) => chosen(name, drafts[name]),
  );
  return {
    runtime,
    /** An allowed one that gets the default changes places with it, so both stay. */
    setRuntime(next: Runtime) {
      setAllowed(allowed.map((name) => (name === next ? runtime : name)));
      setDefault(next);
    },
    allowed,
    allow: (name: Runtime, yes: boolean) =>
      setAllowed(yes ? [...allowed, name] : allowed.filter((one) => one !== name)),
    drafts,
    change: (name: Runtime, some: Record<string, string>) =>
      setDrafts({ ...drafts, [name]: { ...drafts[name], ...some } }),
    value,
    others: otherValues,
    changed: changesOf(agent, value).length > 0 || sayAll(others) !== sayAll(otherValues),
  };
}

type Values = { runtime: Runtime };
export type Change = { name: string; from: string; to: string };

/** What is different between two agents, in words. */
export function changesOf(from: Values, to: Values): Change[] {
  const [old, now] = [textsOf(from), textsOf(to)];
  const labels = new Map([
    ["runtime", "Program"],
    ["model", "Model"],
    ["effort", "Effort"],
    ...AGENTS[to.runtime].limits.map(({ key, label }) => [key, label] as const),
  ]);
  const say = (key: string, text: string | undefined) => {
    if (key === "runtime") return AGENTS[text as Runtime].name;
    return text || (key === "effort" ? "automatic" : "nothing");
  };
  return [...labels].flatMap(([key, name]) =>
    (old[key] ?? "") === (now[key] ?? "")
      ? []
      : [{ name, from: say(key, old[key]), to: say(key, now[key]) }],
  );
}

/** The other agents in one line, always in the same order. */
function sayAll(agents: Values[]): string {
  const say = (agent: Values) => {
    const { runtime: _, model, effort, ...limits } = textsOf(agent);
    const numbers = AGENTS[agent.runtime].limits.map(({ key }) => `${key} ${limits[key]}`);
    return `${AGENTS[agent.runtime].name} (${[model, ...(effort ? [effort] : []), ...numbers].join(", ")})`;
  };
  const sorted = NAMES.flatMap((name) => agents.find(({ runtime }) => runtime === name) ?? []);
  return sorted.map(say).join("; ") || "none";
}

/** The same for the other agents. */
export function otherChanges(from: Values[], to: Values[]): Change[] {
  const [old, now] = [sayAll(from), sayAll(to)];
  return old === now ? [] : [{ name: "Other agents", from: old, to: now }];
}

type Props = { choices: AgentChoices; agent: ReturnType<typeof useAgent> };

/** The program, its model, how much it thinks and its limits. Then the others that a story can take. */
export function AgentChoice({ choices: { guide, modelsChecked }, agent }: Props) {
  const fields = (runtime: Runtime) => (
    <AgentFields
      runtime={runtime}
      guide={guide[runtime]}
      modelsChecked={modelsChecked}
      draft={agent.drafts[runtime] ?? {}}
      onChange={(some) => agent.change(runtime, some)}
    />
  );
  return (
    <>
      <Field
        label="Program"
        hint="The default. A story starts with it when you choose no other one."
        className="max-w-[372px]"
      >
        <Select
          value={agent.runtime}
          onChange={(event) => agent.setRuntime(event.target.value as Runtime)}
        >
          {NAMES.map((key) => (
            <option key={key} value={key}>
              {AGENTS[key].name}
            </option>
          ))}
        </Select>
      </Field>
      {fields(agent.runtime)}
      <Group title="Other agents">
        <p className="text-quiet">
          When you start a story, you can choose one of these instead. Each one needs its own key on
          GitHub.
        </p>
        <div className="border-t border-line">
          {NAMES.filter((name) => name !== agent.runtime).map((name) => (
            <div key={name} className="border-b border-line py-1">
              <Choice
                type="checkbox"
                checked={agent.allowed.includes(name)}
                onChange={({ target }) => agent.allow(name, target.checked)}
              >
                {AGENTS[name].name}
              </Choice>
              {agent.allowed.includes(name) && (
                <Fold
                  title={`Model and limits of ${AGENTS[name].name}`}
                  className="ml-6"
                  // The browser can only show what is wrong when it is open.
                  onInvalidCapture={({ currentTarget }) => {
                    currentTarget.open = true;
                  }}
                >
                  <div className="grid gap-6 pt-2">{fields(name)}</div>
                </Fold>
              )}
            </div>
          ))}
        </div>
      </Group>
    </>
  );
}
