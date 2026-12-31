import type { Kind } from "../../../../src/core/kind.js";
import type { BacklogIssue, RunLimit } from "../../../../src/github/starter.js";
import type { ChosenSetup, RepoSetup, Suggestion } from "../../../../src/github/suggest.js";
import { Card, Field, Select } from "../components/form.js";
import { ModelsChecked } from "../components/models-checked.js";
import { AgentKey } from "../config/agent-key.js";
import { AGENTS } from "../settings/agent-fields.js";
import { costOf } from "./cost.js";

/** What a person picked for one story. Without anything, it is the trial or what ForgeDev suggests. */
export type Pick = {
  kind?: Kind;
  from?: "trial" | "forgedev" | "file" | "own" | "other";
  /** For "other". */
  runtime?: string;
  model?: string;
  effort?: string;
};

const KINDS: [Kind, string][] = [
  ["unknown", "I do not know"],
  ["feature", "Something new"],
  ["bug", "A bug"],
  ["refactor", "A refactoring"],
  ["performance", "Performance"],
  ["tests", "Tests"],
  ["docs", "Documentation"],
  ["chore", "Upkeep, such as new packages"],
];

export type Start = {
  kind?: Kind | undefined;
  /** Missing for the one of `forge.yml`. */
  setup?: ChosenSetup | undefined;
  trial?: true;
  limit: RunLimit | undefined;
};
type Story = Partial<{ suggestions: BacklogIssue["suggestions"]; repoSetup: RepoSetup }> & {
  limit: RunLimit | undefined;
};

function suggestionOf({ suggestions, repoSetup }: Story, { kind }: Pick): Suggestion | undefined {
  if (!suggestions || !repoSetup?.takesChoice) return undefined;
  return suggestions.byKind[kind ?? suggestions.kind];
}

const otherOf = ({ repoSetup }: Story, { from, runtime }: Pick) =>
  from === "other" ? repoSetup?.others.find(({ agent }) => agent.runtime === runtime) : undefined;

/** Without an agent that `forge.yml` does not allow any more, so that the page shows what starts. */
const knownPick = (story: Story, pick: Pick = {}): Pick => {
  if (pick.from !== "other" || otherOf(story, pick)) return pick;
  const { from: _, runtime: __, ...rest } = pick;
  return rest;
};

/** What starts, and what it can cost. */
export function startOf(story: Story, picked?: Pick): Start {
  const pick = knownPick(story, picked);
  const { limit, repoSetup } = story;
  const suggestion = suggestionOf(story, pick);
  const { kind, from = suggestion?.trial ? "trial" : "forgedev" } = pick;
  if (!suggestion || !repoSetup || from === "file") return { kind, limit };
  if (from === "trial" && suggestion.trial) {
    const { setup, limit } = suggestion.trial;
    return { kind, setup, trial: true, limit };
  }
  const other = otherOf(story, pick);
  if (other) return { kind, setup: { agent: other.agent }, limit: other.limit };
  if (from === "own") return { kind, setup: ownSetup(repoSetup, pick), limit };
  return { kind, setup: suggestion.setup, limit: suggestion.limit };
}

const effortOf = ({ agent }: RepoSetup["file"]) => ("effort" in agent && agent.effort) || "";

/** The setup of the file with another model and effort, so with the same limits. */
function ownSetup({ file, efforts }: RepoSetup, { model, effort }: Pick): ChosenSetup {
  const { agent, ...later } = file;
  const next = { ...agent, model: model ?? agent.model };
  if (next.runtime !== "claude-code") return { agent: next, ...later };
  const { effort: _, ...rest } = next;
  const chosen = efforts.find(({ id }) => id === (effort ?? effortOf(file)))?.id;
  return { agent: { ...rest, ...(chosen && { effort: chosen }) }, ...later };
}

type Words = { model?: string | undefined; effort?: string | undefined };

export function SetupChoice(props: {
  repo: string;
  story: Story;
  /** Makes the names of the radio buttons different for each story. */
  name: string;
  pick: Pick | undefined;
  onPick: (pick: Pick) => void;
}) {
  const { repo, story, name, onPick } = props;
  const pick = knownPick(story, props.pick);
  const { repoSetup, suggestions, limit } = story;
  if (!repoSetup || !suggestions) return null;
  const { file, others, models, efforts } = repoSetup;
  const say = ({ model, effort }: Words) => {
    const level = efforts.find(({ id }) => id && id === effort)?.name.toLowerCase();
    const known = models.find(({ id }) => id === model)?.name ?? model;
    return [known, level && `${level} effort`].filter(Boolean).join(", ");
  };
  const cost = (one: RunLimit | undefined) => `Up to about ${costOf([one])}.`;
  const suggestion = suggestionOf(story, pick);
  const runtime = (startOf(story, pick).setup ?? file).agent.runtime;
  const key = <AgentKey key={runtime} repo={repo} runtime={runtime} isStart />;
  if (!suggestion) {
    return (
      <>
        <p className="mt-3 text-quiet">
          It starts with {say(file.agent)}, as forge.yml says. This repo uses a Forge from before
          ForgeDev could suggest a setup. Update the commit in its workflow to get suggestions.
        </p>
        {key}
      </>
    );
  }
  const later = suggestion.setup.later_rounds;
  const isFile = JSON.stringify(suggestion.setup) === JSON.stringify(file);
  const { trial } = suggestion;
  const from = pick.from ?? (trial ? "trial" : "forgedev");
  const radio = (value: NonNullable<Pick["from"]>) => ({
    ...{ name, value, checked: from === value },
    onChange: () => onPick({ ...pick, from: value }),
  });
  // A sensitive story gets the same answer for each kind.
  const asks = suggestions.kind === "unknown" && suggestions.byKind.unknown?.level === "file";
  return (
    <div className="mt-4 grid gap-4">
      {asks && (
        <Field
          label="What kind of work is it?"
          hint="The issue gets a label for it."
          className="max-w-[372px]"
        >
          <Select
            value={pick.kind ?? "unknown"}
            onChange={({ target }) => {
              const kind = KINDS.find(([id]) => id === target.value)?.[0] ?? "unknown";
              onPick({ ...pick, kind });
            }}
          >
            {KINDS.map(([id, words]) => (
              <option key={id} value={id}>
                {words}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 font-semibold">Setup of this run</legend>
        {trial && (
          <Card
            title={`Trial of a cheaper setup: ${say(trial.setup.agent)}`}
            about={`${trial.reason} ${cost(trial.limit)} forge.yml allows trials for at most 1 of 10 safe stories. Take another one below if this story should start as usual.`}
            {...radio("trial")}
          />
        )}
        <Card
          title={`ForgeDev suggests ${say(suggestion.setup.agent)}`}
          about={[
            suggestion.reason,
            ...(later && !isFile ? [`Later rounds: ${say(later)}.`] : []),
            cost(suggestion.limit),
          ].join(" ")}
          {...radio("forgedev")}
        />
        {!isFile && (
          <Card
            title={`As in forge.yml: ${say(file.agent)}`}
            about={cost(limit)}
            {...radio("file")}
          />
        )}
        {models.length > 1 && (
          <Card
            title="Another model"
            about={`With the limits of forge.yml. ${cost(limit)}`}
            {...radio("own")}
          />
        )}
        {others.map(({ agent, limit }) => (
          <Card
            key={agent.runtime}
            title={`${AGENTS[agent.runtime].name}: ${say(agent)}`}
            about={`Another agent that forge.yml allows, with its own limits. ${cost(limit)}`}
            {...{ name, value: agent.runtime }}
            checked={from === "other" && pick.runtime === agent.runtime}
            onChange={() => onPick({ ...pick, from: "other", runtime: agent.runtime })}
          />
        ))}
      </fieldset>
      {from === "own" && (
        <div className="grid max-w-[760px] grid-cols-2 gap-4 @max-md:grid-cols-1">
          <Field label="Model">
            <Select
              value={pick.model ?? file.agent.model}
              onChange={({ target }) => onPick({ ...pick, model: target.value })}
            >
              {models.every(({ id }) => id !== file.agent.model) && (
                <option value={file.agent.model}>{file.agent.model}</option>
              )}
              {models.map(({ id, name, about }) => (
                <option key={id} value={id}>
                  {name}. {about}
                </option>
              ))}
            </Select>
          </Field>
          {efforts.length > 0 && (
            <Field label="Effort">
              <Select
                value={pick.effort ?? effortOf(file)}
                onChange={({ target }) => onPick({ ...pick, effort: target.value })}
              >
                {efforts.map(({ id, name, about }) => (
                  <option key={id} value={id}>
                    {name}. {about}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="col-span-full">
            <ModelsChecked date={repoSetup.modelsChecked} />
          </div>
        </div>
      )}
      {key}
    </div>
  );
}
