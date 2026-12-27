import { useState } from "react";
import type { AgentGuide, AgentModel, AgentPreset } from "../../../../src/core/agent-guide.js";
import { Field, Group, Input, Select } from "../components/form.js";
import { Code } from "../components/parts.js";

type Runtime = keyof AgentGuide;
type Draft = Record<string, string>;
type Limit = {
  key: string;
  label: string;
  /** The least that Forge accepts, and the steps of the field. */
  min: number;
  exact?: number;
  /** What the slider goes over. The field takes more. */
  range: [from: number, to: number, step: number];
};

const MINUTES: Limit = { key: "timeout_minutes", label: "Minutes", min: 1, range: [5, 120, 5] };
export const AGENTS: Record<Runtime, { name: string; limits: Limit[] }> = {
  "claude-code": {
    name: "Claude Code",
    limits: [
      { key: "max_usd", label: "US dollars", min: 0.01, exact: 0.01, range: [0.5, 25, 0.5] },
      { key: "max_turns", label: "Turns of the agent", min: 1, range: [10, 200, 10] },
      MINUTES,
    ],
  },
  copilot: {
    name: "GitHub Copilot",
    limits: [
      { key: "max_credits", label: "AI credits, each $0.01", min: 30, range: [50, 2500, 50] },
      MINUTES,
    ],
  },
  opencode: {
    name: "OpenCode",
    limits: [
      { key: "max_steps", label: "Steps of the agent", min: 1, range: [10, 200, 10] },
      MINUTES,
    ],
  },
  codex: {
    name: "Codex",
    limits: [
      {
        ...{ key: "max_tokens", label: "Tokens, without those from the cache" },
        ...{ min: 10_000, range: [100_000, 3_000_000, 100_000] },
      },
      MINUTES,
    ],
  },
};

/** As text, so that a field can be empty while a person types. */
export const textsOf = (agent: object): Draft =>
  Object.fromEntries(Object.entries(agent).map(([key, value]) => [key, String(value)]));

/** With an empty effort for a preset without one, so that it removes the one of before. */
const presetOf = ({ values }: AgentPreset): Draft => ({ effort: "", ...textsOf(values) });

const isSame = (draft: Draft, preset: AgentPreset) =>
  (draft.effort ?? "") === presetOf(preset).effort &&
  Object.entries(textsOf(preset.values)).every(([key, value]) =>
    key === "model" || key === "runtime" || key === "effort"
      ? draft[key] === value
      : Number(draft[key]) === Number(value),
  );

type Props = {
  runtime: Runtime;
  guide: AgentGuide[Runtime];
  draft: Draft;
  onChange: (change: Draft) => void;
};

/** Good values to start from, and each one can still be changed. */
export function AgentFields({
  runtime,
  guide: { models, efforts, presets },
  draft,
  onChange,
}: Props) {
  const { name, limits } = AGENTS[runtime];
  const isOwn = !presets.some((one) => isSame(draft, one));
  return (
    <>
      <Group title="Start from">
        <div className="grid grid-cols-3 gap-4 @max-md:grid-cols-1">
          {presets.map((preset) => (
            <label
              key={preset.name}
              className="flex items-start gap-3 border border-edge px-4 py-3 has-checked:border-ink has-checked:bg-soft"
            >
              <input
                type="radio"
                name="preset"
                className="mt-0.5"
                checked={isSame(draft, preset)}
                onChange={() => onChange(presetOf(preset))}
              />
              <span className="min-w-0">
                <span className="block font-[650]">{preset.name}</span>
                <span className="block text-quiet">{preset.about}</span>
              </span>
            </label>
          ))}
        </div>
        {isOwn && <p className="text-quiet">These are your own values.</p>}
      </Group>
      <ModelField
        key={runtime}
        label={`Model of ${name}`}
        models={models}
        value={draft.model ?? ""}
        onChange={(model) => onChange({ model })}
      />
      {efforts.length > 0 && (
        <Group title="Effort">
          <p className="text-quiet">
            How much the agent thinks. After the model, this changes the cost the most.
          </p>
          <div className="border-t border-line">
            {efforts.map(({ id, name, about }) => (
              <label
                key={id}
                className="flex min-h-11 items-center gap-3 border-b border-line px-1 py-2 has-checked:bg-soft"
              >
                <input
                  type="radio"
                  name="effort"
                  checked={(draft.effort ?? "") === id}
                  onChange={() => onChange({ effort: id })}
                />
                <span className="w-[92px] flex-none font-[650]">{name}</span>
                <span className="min-w-0 text-quiet">{about}</span>
              </label>
            ))}
          </div>
        </Group>
      )}
      <Group title="Limits of one run">
        <p className="text-quiet">The run stops at the first one that it reaches.</p>
        {limits.map((limit) => (
          <LimitField
            key={limit.key}
            limit={limit}
            value={draft[limit.key] ?? ""}
            onChange={(value) => onChange({ [limit.key]: value })}
          />
        ))}
      </Group>
    </>
  );
}

const OTHER = "other";

type ModelProps = {
  label: string;
  models: AgentModel[];
  value: string;
  onChange: (model: string) => void;
};

function ModelField({ label, models, value, onChange }: ModelProps) {
  const known = models.find(({ id }) => id === value);
  const [typing, setTyping] = useState(!known);
  // A preset can choose a model while the field for another one is open.
  const other = typing || !known;
  return (
    <div className="grid grid-cols-2 gap-4 @max-md:grid-cols-1">
      <Field label={label} hint={!other && known.about}>
        <Select
          value={other ? OTHER : value}
          onChange={({ target }) => {
            setTyping(target.value === OTHER);
            if (target.value !== OTHER) onChange(target.value);
          }}
        >
          {models.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
          <option value={OTHER}>Another model</option>
        </Select>
      </Field>
      {other ? (
        <Field label="Name of the model" hint="Exactly as the program writes it">
          <Input
            value={value}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            required
          />
        </Field>
      ) : (
        <p className="self-start pt-9.5 text-quiet">
          <Code>{value}</Code>
        </p>
      )}
    </div>
  );
}

type LimitProps = { limit: Limit; value: string; onChange: (value: string) => void };

function LimitField({ limit: { label, min, exact = 1, range }, value, onChange }: LimitProps) {
  const [from, to, step] = range;
  return (
    <div className="grid grid-cols-[180px_1fr_112px] items-center gap-5 @max-md:grid-cols-[1fr_112px]">
      <span className="font-semibold">{label}</span>
      <input
        type="range"
        aria-label={`${label}, slider`}
        className="@max-md:order-last @max-md:col-span-2"
        min={from}
        max={to}
        step={step}
        value={value || from}
        onChange={(event) => onChange(event.target.value)}
      />
      <Input
        type="number"
        aria-label={label}
        min={min}
        step={exact}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
      />
    </div>
  );
}
