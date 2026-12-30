import { useState } from "react";
import type { AgentChoices, Settings } from "../../../../src/github/setup.js";
import { Field, Select } from "../components/form.js";
import { AGENTS, AgentFields, textsOf } from "./agent-fields.js";

export type Agent = Settings["values"]["agent"];

/** What a person chooses while the form is open. `value` is for `forge.yml`; the server checks it. */
export function useAgent(agents: Agent[], agent: Agent) {
  const [runtime, setRuntime] = useState(agent.runtime);
  // One for each agent, so nothing is lost when a person looks at the other one.
  const [drafts, setDrafts] = useState(() => {
    const { timeout_minutes } = agent;
    const all = [...agents.map((other) => ({ ...other, timeout_minutes })), agent];
    return Object.fromEntries(all.map((one) => [one.runtime, textsOf(one)]));
  });
  const draft = drafts[runtime] ?? {};
  const value = {
    runtime,
    model: draft.model,
    ...(draft.effort && { effort: draft.effort }),
    ...Object.fromEntries(AGENTS[runtime].limits.map(({ key }) => [key, Number(draft[key])])),
  };
  const change = (some: Record<string, string>) =>
    setDrafts({ ...drafts, [runtime]: { ...draft, ...some } });
  return { runtime, setRuntime, draft, change, value, changed: changesOf(agent, value).length > 0 };
}

type Values = { runtime: Agent["runtime"] };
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
    if (key === "runtime") return AGENTS[text as Agent["runtime"]].name;
    return text || (key === "effort" ? "automatic" : "nothing");
  };
  return [...labels].flatMap(([key, name]) =>
    (old[key] ?? "") === (now[key] ?? "")
      ? []
      : [{ name, from: say(key, old[key]), to: say(key, now[key]) }],
  );
}

type Props = { choices: AgentChoices; agent: ReturnType<typeof useAgent> };

/** The program, its model, how much it thinks and its limits. */
export const AgentChoice = ({ choices: { guide, modelsChecked }, agent }: Props) => (
  <>
    <Field label="Program" className="max-w-[372px]">
      <Select
        value={agent.runtime}
        onChange={(event) => agent.setRuntime(event.target.value as Agent["runtime"])}
      >
        {Object.entries(AGENTS).map(([key, { name }]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </Select>
    </Field>
    <AgentFields
      runtime={agent.runtime}
      guide={guide[agent.runtime]}
      modelsChecked={modelsChecked}
      draft={agent.draft}
      onChange={agent.change}
    />
  </>
);
