import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { AgentChoices, Settings } from "../../../../src/github/setup.js";
import { Button } from "../components/button.js";
import { Choice } from "../components/form.js";
import { PartPanel, PartTabs } from "../components/parts.js";
import { AgentKey } from "../config/agent-key.js";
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

type Props = {
  choices: AgentChoices;
  agent: ReturnType<typeof useAgent>;
  /** Where the keys must be. A workspace has several repos, and says it on its own screen. */
  repo?: string;
};

/** A tab for each agent, with its own model and limits. One of them is the default. */
export function AgentChoice({ choices: { guide, modelsChecked }, agent, repo }: Props) {
  const [shown, setShown] = useState<Runtime>(agent.runtime);
  const panels = useRef<HTMLDivElement>(null);
  const isDefault = (name: Runtime) => name === agent.runtime;
  const isOn = (name: Runtime) => isDefault(name) || agent.allowed.includes(name);
  /** The browser can only show what is wrong in the open tab. The first problem decides which. */
  const showProblem = (name: Runtime) => {
    const open = panels.current?.querySelector("[role=tabpanel]:not([hidden])");
    if (!open?.querySelector(":invalid")) flushSync(() => setShown(name));
  };
  return (
    <section aria-labelledby="agents">
      <h2 id="agents" className="type-section">
        Agents
      </h2>
      <p className="mt-1.5 mb-3 text-quiet">
        A story starts with the default one. Turn on others, and you can choose one of them when you
        start a story.
      </p>
      <PartTabs
        label="Agents"
        shown={shown}
        onShow={setShown}
        parts={NAMES.map((name) => ({
          ...{ id: name, name: AGENTS[name].name },
          note: isDefault(name) ? "default" : isOn(name) ? "on" : "off",
        }))}
      />
      <div ref={panels}>
        {NAMES.map((name) => (
          <PartPanel
            key={name}
            id={name}
            shown={shown}
            className="grid gap-6 pt-5"
            onInvalidCapture={() => showProblem(name)}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              {isDefault(name) ? (
                <p>{AGENTS[name].name} is the default agent.</p>
              ) : (
                <Choice
                  type="checkbox"
                  checked={isOn(name)}
                  onChange={({ target }) => agent.allow(name, target.checked)}
                >
                  Use {AGENTS[name].name} for some stories
                </Choice>
              )}
              {isOn(name) && !isDefault(name) && (
                <Button onClick={() => agent.setRuntime(name)}>Make it the default</Button>
              )}
            </div>
            {isOn(name) ? (
              <>
                {repo && <AgentKey repo={repo} runtime={name} isStart />}
                <AgentFields
                  runtime={name}
                  guide={guide[name]}
                  modelsChecked={modelsChecked}
                  draft={agent.drafts[name] ?? {}}
                  onChange={(some) => agent.change(name, some)}
                />
              </>
            ) : (
              <p className="text-quiet">
                It is off. Turn it on to set its model and limits. It needs its own key on GitHub.
              </p>
            )}
          </PartPanel>
        ))}
      </div>
    </section>
  );
}
