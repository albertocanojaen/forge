import { type ReactNode, useState } from "react";
import type { TerminalState } from "../../../../src/agent/terminal.js";
import type { ProjectStart } from "../../../../src/core/plan.js";
import { messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Choice } from "../components/form.js";
import { LINK, Loading, Problem } from "../components/parts.js";
import { TEMPLATES } from "../links.js";
import { DRAFT, neededBy, saveStart, type Template, useTemplates } from "./templates.js";

type Props = { plan: number; start: ProjectStart | undefined; onNext: () => void };

/** The first step of a project. The agent gets the choice, and Forge makes the repo from it. */
export function StartFrom({ plan, start: saved, onNext }: Props) {
  const { data, error, reload } = useTemplates();
  const agent = useLoad<TerminalState>(`plans/${DRAFT}/${plan}/agent`).data;
  const [problem, setProblem] = useState<string>();
  /** Shown at once, before the server has it. */
  const [asked, setAsked] = useState<ProjectStart | null>();
  const start = asked === undefined ? saved : (asked ?? undefined);
  const running = agent?.running ?? false;
  const choose = async (next: ProjectStart | null) => {
    setAsked(next);
    setProblem(undefined);
    try {
      await saveStart(plan, next);
    } catch (error) {
      setProblem(messageOf(error));
      setAsked(undefined);
    }
  };
  const row = (id: string | undefined, name: string, text: string, children?: ReactNode) => (
    <li key={id ?? ""} className="border-b border-line py-3">
      <label className="flex items-start gap-3">
        <input
          type="radio"
          name="template"
          className="mt-0.5"
          aria-label={name}
          checked={start?.template === id}
          disabled={running}
          onChange={() => choose(id ? { template: id, parts: [] } : null)}
        />
        <span>
          <span className="block font-[650]">{name}</span>
          <span className="block max-w-[780px] text-quiet">{text}</span>
        </span>
      </label>
      {children}
    </li>
  );
  return (
    <>
      <p className="mb-3 text-quiet">
        Working code, tests, CI and rules for the new repo.{" "}
        <a href={TEMPLATES} className={LINK}>
          See all templates, or add your own
        </a>
      </p>
      {running && (
        <p className="mb-3 font-semibold">
          The agent knows this choice already. Stop it to change the template.
        </p>
      )}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} retry={reload} />}
      {!data && !error && <Loading>Reading the templates</Loading>}
      {data && (
        <ul aria-label="Templates" className="border-t border-ink">
          {row(
            undefined,
            "Let the agent recommend one",
            "It asks what you want to build first, and then says which one fits and why.",
          )}
          {data.templates
            .filter(({ problem }) => !problem)
            .map(({ id, name, description, parts }) =>
              row(
                id,
                name,
                description,
                start?.template === id && parts.length > 0 && (
                  <Parts
                    parts={parts}
                    chosen={start.parts}
                    disabled={running}
                    onChange={(parts) => choose({ template: id, parts })}
                  />
                ),
              ),
            )}
        </ul>
      )}
      <Button variant="main" className="mt-5" onClick={onNext}>
        Go on to the plan
      </Button>
    </>
  );
}

type PartsProps = {
  parts: Template["parts"];
  chosen: string[];
  disabled: boolean;
  onChange: (parts: string[]) => void;
};

function Parts({ parts, chosen, disabled, onChange }: PartsProps) {
  const needed = neededBy(chosen, parts);
  return (
    <fieldset className="mt-3 pl-7">
      <legend className="font-semibold">Parts that you want for sure</legend>
      <p className="text-quiet">Not sure? Leave them. The agent asks about the others.</p>
      {parts.map(({ id, description }) => (
        <Choice
          key={id}
          type="checkbox"
          aria-label={id}
          checked={chosen.includes(id) || needed.has(id)}
          disabled={disabled || needed.has(id)}
          onChange={({ target }) =>
            onChange(target.checked ? [...chosen, id] : chosen.filter((one) => one !== id))
          }
        >
          <span>
            <span className="font-semibold">{id}</span>{" "}
            <span className="text-quiet">
              {description}
              {needed.has(id) && ". Another part needs it"}
            </span>
          </span>
        </Choice>
      ))}
    </fieldset>
  );
}
