import type { Kind } from "../../../../src/core/kind.js";
import type { BacklogIssue, RunLimit } from "../../../../src/github/starter.js";
import type { ChosenSetup, RepoSetup, Suggestion } from "../../../../src/github/suggest.js";
import { cn } from "../cn.js";
import { Card, Field, Select } from "../components/form.js";
import { ModelsChecked } from "../components/models-checked.js";
import { Fold, LINK } from "../components/parts.js";
import { AgentKey } from "../config/agent-key.js";
import { repoLink } from "../links.js";
import { AGENTS } from "../settings/agent-fields.js";
import { costOf } from "./cost.js";

/** What a person picked for one story. Without anything, it is the trial or the default agent. */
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
type Story = {
  suggestions?: BacklogIssue["suggestions"];
  runner?: BacklogIssue["runner"];
  repoSetup?: RepoSetup;
  limit: RunLimit | undefined;
};

function suggestionOf({ suggestions, repoSetup }: Story, { kind }: Pick): Suggestion | undefined {
  if (!suggestions || !repoSetup?.takesChoice) return undefined;
  return suggestions.byKind[kind ?? suggestions.kind];
}

const otherOf = ({ repoSetup }: Story, { from, runtime }: Pick) =>
  from === "other" ? repoSetup?.others.find(({ agent }) => agent.runtime === runtime) : undefined;

/** Without an agent that `forge.yml` does not allow any more, so that the page shows what starts. */
function knownPick(story: Story, pick: Pick = {}): Pick {
  const { from, runtime: _, ...rest } = pick;
  if (from && (from !== "other" || otherOf(story, pick))) return pick;
  // What the issue says counts until a person picks something here.
  const { runner, repoSetup } = story;
  if (!runner) return rest;
  if (runner === "forgedev") return { ...rest, from: "forgedev" };
  if (runner === repoSetup?.file.agent.runtime) return { ...rest, from: "file" };
  const wanted: Pick = { ...rest, from: "other", runtime: runner };
  return otherOf(story, wanted) ? wanted : rest;
}

/** What starts, and what it can cost. */
export function startOf(story: Story, picked?: Pick): Start {
  const pick = knownPick(story, picked);
  const { limit, repoSetup } = story;
  const suggestion = suggestionOf(story, pick);
  const { kind, from = suggestion?.trial ? "trial" : "file" } = pick;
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
  const now = startOf(story, pick).setup ?? file;
  const { runtime } = now.agent;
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
  const { trial } = suggestion;
  const from = pick.from ?? (trial ? "trial" : "file");
  const radio = (value: NonNullable<Pick["from"]>) => ({
    ...{ name, value, checked: from === value },
    onChange: () => onPick({ ...pick, from: value }),
  });
  const agentRadio = (checked: boolean, next: Pick) => ({
    ...{ name: `${name} agent`, checked },
    onChange: () => onPick(next),
  });
  const { from: _, runtime: __, ...usual } = pick;
  const isDefault = from !== "other" && from !== "forgedev";
  const mine = startOf(story, isDefault ? pick : { ...pick, from: "file" });
  const nameOf = (agent: ChosenSetup["agent"]) => `${AGENTS[agent.runtime].name}: ${say(agent)}`;
  const { runner } = story;
  const isGone =
    runner !== undefined &&
    runner !== "forgedev" &&
    [file.agent, ...others.map(({ agent }) => agent)].every(({ runtime }) => runtime !== runner);
  // A sensitive story gets the same answer for each kind.
  const asks = suggestions.kind === "unknown" && suggestions.byKind.unknown?.level === "file" && (
    <Field
      label="What kind of work is it?"
      hint="ForgeDev can then give advice, and the issue gets a label."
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
  );
  return (
    <div className="mt-4 grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 font-semibold">Who runs it</legend>
        {isGone && (
          <p role="note">
            The issue asks for {AGENTS[runner].name}, which is not on in this repo any more. So the
            default agent is chosen.
          </p>
        )}
        <Card
          title={nameOf((mine.setup ?? file).agent)}
          about={`The default. ${cost(mine.limit)}`}
          {...agentRadio(isDefault, { ...usual, from: trial ? "trial" : "file" })}
        />
        {others.map(({ agent, limit }) => (
          <Card
            key={agent.runtime}
            title={nameOf(agent)}
            about={cost(limit)}
            {...agentRadio(from === "other" && pick.runtime === agent.runtime, {
              ...{ ...pick, from: "other", runtime: agent.runtime },
            })}
          />
        ))}
        <Card
          title={`ForgeDev chooses: ${nameOf(suggestion.setup.agent)}`}
          about={[
            suggestion.reason,
            ...(later ? [`Later rounds: ${say(later)}.`] : []),
            cost(suggestion.limit),
          ].join(" ")}
          {...agentRadio(from === "forgedev", { ...usual, from: "forgedev" })}
        />
        <a href={repoLink(repo, "config/agent")} className={cn(LINK, "justify-self-start")}>
          Change the agents
        </a>
      </fieldset>
      {from === "forgedev" && asks}
      {isDefault && (
        <Fold
          title={
            <>
              <span>Model for this story</span>
              <span className="text-quiet">
                {from === "trial"
                  ? "A trial"
                  : from === "own"
                    ? "Another one"
                    : "As in the tab Agent"}
              </span>
            </>
          }
          className="border-y border-line"
          open={!!trial}
        >
          <div className="grid gap-4 pt-2">
            {asks}
            <fieldset className="grid gap-2">
              <legend className="mb-1.5 font-semibold">Model and effort</legend>
              {trial && (
                <Card
                  title={`Trial of a cheaper setup: ${say(trial.setup.agent)}`}
                  about={`${trial.reason} ${cost(trial.limit)} forge.yml allows trials for at most 1 of 10 safe stories. Take another one below if this story should start as usual.`}
                  {...radio("trial")}
                />
              )}
              <Card
                title={`As in the tab Agent: ${say(file.agent)}`}
                about={cost(limit)}
                {...radio("file")}
              />
              {models.length > 1 && (
                <Card
                  title="Another model"
                  about={`With the same limits. ${cost(limit)}`}
                  {...radio("own")}
                />
              )}
            </fieldset>
            {from === "own" && <OwnModel {...{ repoSetup, pick, onPick }} />}
          </div>
        </Fold>
      )}
      {key}
    </div>
  );
}

type OwnProps = { repoSetup: RepoSetup; pick: Pick; onPick: (pick: Pick) => void };

function OwnModel({ repoSetup, pick, onPick }: OwnProps) {
  const { file, models, efforts, modelsChecked } = repoSetup;
  return (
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
        <ModelsChecked date={modelsChecked} />
      </div>
    </div>
  );
}
