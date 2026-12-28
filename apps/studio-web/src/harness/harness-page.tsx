import { useState } from "react";
import type { Choice, Environment, HarnessChange, Level } from "../../../../src/core/harness.js";
import type { HarnessPreview, HarnessState } from "../../../../src/github/harness.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Card, Field, Group, Input, Choice as Tick } from "../components/form.js";
import {
  Code,
  Fold,
  LateFold,
  Loading,
  Page,
  PageHeader,
  Problem,
  Section,
  Text,
} from "../components/parts.js";
import { PullDone, useSend } from "../components/pull.js";
import { NewText } from "../files/new-text.js";

const PROGRAMS: Record<Environment, string> = {
  "claude-code": "Claude Code",
  copilot: "Copilot in an editor",
  "copilot-cli": "Copilot CLI",
  opencode: "OpenCode",
};

/** What the agents of people get in this repo. A run in CI does not read it. */
export function HarnessPage({ repo }: { repo: string }) {
  const [from, setFrom] = useState<string>();
  const query = from === undefined ? "" : `?from=${encodeURIComponent(from)}`;
  const { data, error, loading, reload } = useLoad<HarnessState>(`repos/${repo}/harness${query}`);
  return (
    <Page>
      <PageHeader
        title="Harness"
        intro="Skills, rules, agents and MCP servers for the agents that people use in this repo. A change goes into a pull request."
      >
        <Button onClick={reload} busy={loading}>
          {loading ? "Loading" : "Load again"}
        </Button>
      </PageHeader>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && (
        <Loading shape="rows" count={7}>
          Reading the catalog
        </Loading>
      )}
      {data && <Bundles key={`${data.base.sha} ${data.commit}`} repo={repo} state={data} />}
      {(data || error) && (
        <Catalog key={data?.source} source={data?.source ?? from ?? ""} onChoose={setFrom} />
      )}
    </Page>
  );
}

function Catalog({ source, onChoose }: { source: string; onChoose: (source: string) => void }) {
  const [name, setName] = useState(source);
  return (
    <Fold title="Use another catalog" className="mt-8 border-t border-line">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onChoose(name.trim());
        }}
      >
        <Field label="Repo of the catalog" className="w-80 max-w-full">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="owner/name"
            required
            spellCheck={false}
          />
        </Field>
        <Button type="submit" className="h-11" disabled={name.trim() === source}>
          Use this catalog
        </Button>
      </form>
    </Fold>
  );
}

const toggled = <T,>(all: T[], one: T, on: boolean) =>
  on ? [...all, one] : all.filter((other) => other !== one);

function Bundles({ repo, state }: { repo: string; state: HarnessState }) {
  const { base, bundles, commit, found, installed, levels, source, version } = state;
  const [programs, setPrograms] = useState<Environment[]>(
    installed?.choice.environments ?? (found.length > 0 ? found : ["claude-code"]),
  );
  const [chosen, setChosen] = useState<Choice["bundles"]>(installed?.choice.bundles ?? {});
  const [preview, setPreview] = useState<{ busy?: boolean; data?: HarnessPreview; error?: string }>(
    {},
  );
  const [level, setLevel] = useState<Level>(installed?.choice.level ?? "balanced");
  const names = Object.keys(chosen);
  const change = (next: Choice["bundles"]) => {
    setChosen(next);
    setPreview({});
  };
  const wish = {
    ...{ base, commit },
    choice: {
      source,
      environments: programs,
      bundles: chosen,
      ...(levels.length > 0 && { level }),
    },
  };
  const show = async () => {
    setPreview({ busy: true });
    try {
      const path = `repos/${repo}/harness/check`;
      setPreview({ data: await call<HarnessPreview>(path, "POST", wish) });
    } catch (error) {
      setPreview({ error: messageOf(error) });
    }
  };
  const fitting = bundles.filter(({ fits }) => fits);
  const others = bundles.filter(({ fits }) => !fits);
  const listOf = (some: HarnessState["bundles"]) => (
    <ul className="border-t border-ink">
      {some.map(({ id, step, description, conflicts, mcps, fits }) => {
        const on = Object.hasOwn(chosen, id);
        const other = conflicts.find((one) => names.includes(one));
        const servers = chosen[id]?.mcps ?? [];
        return (
          <li key={id} className="border-b border-line py-2.5">
            <Tick
              type="checkbox"
              checked={on}
              disabled={!on && other !== undefined}
              onChange={() => {
                const { [id]: _, ...rest } = chosen;
                change(on ? rest : { ...rest, [id]: { mcps: [] } });
              }}
            >
              <span>
                <span className="font-[650]">{step}</span>{" "}
                <span className="text-quiet">
                  {description}
                  {other && !on && `. Not together with ${other}`}
                  {fits && (
                    <>
                      . Found <Code>{fits.name}</Code>
                      {fits.folder && (
                        <>
                          {" "}
                          in <Code>{fits.folder}</Code>
                        </>
                      )}
                    </>
                  )}
                </span>
              </span>
            </Tick>
            {on && mcps.length > 0 && (
              <div className="pl-[26px]">
                {mcps.map((mcp) => (
                  <Tick
                    key={mcp.id}
                    type="checkbox"
                    checked={servers.includes(mcp.id)}
                    onChange={(event) =>
                      change({
                        ...chosen,
                        [id]: { mcps: toggled(servers, mcp.id, event.target.checked) },
                      })
                    }
                  >
                    <span>
                      With {mcp.id} <span className="text-quiet">{mcp.description}</span>
                    </span>
                  </Tick>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="mt-7 grid gap-8">
      {installed && !installed.newest && (
        <p role="status" className="border border-line px-5 py-[18px]">
          Version {version} is there. This repo has {installed.version || "another one"}. Show the
          files to take it.
        </p>
      )}
      <Group title="Programs that people use here">
        <div className="flex flex-wrap gap-x-8">
          {(Object.keys(PROGRAMS) as Environment[]).map((one) => (
            <Tick
              key={one}
              type="checkbox"
              checked={programs.includes(one)}
              onChange={(event) => {
                setPrograms(toggled(programs, one, event.target.checked));
                setPreview({});
              }}
            >
              {PROGRAMS[one]}
            </Tick>
          ))}
        </div>
      </Group>
      {fitting.length > 0 && (
        <Group title="For the packages of this repo">
          <p className="mb-3 text-quiet">Nothing is added before you choose it.</p>
          {listOf(fitting)}
        </Group>
      )}
      <Group title={fitting.length > 0 ? "Others" : "Steps of the work"}>{listOf(others)}</Group>
      {levels.length > 0 && (
        <Group title="What the agents may cost">
          <div className="grid grid-cols-3 gap-4 @max-md:grid-cols-1">
            {levels.map(({ id, name, about }) => (
              <Card
                key={id}
                name="level"
                title={name}
                about={about}
                checked={level === id}
                onChange={() => {
                  setLevel(id);
                  setPreview({});
                }}
              />
            ))}
          </div>
          {installed && !installed.choice.level && (
            <p className="text-quiet">
              This repo has no level yet, so its agents use the model of each session. A pull
              request from here sets one.
            </p>
          )}
          <Fold title="Which agent gets which model">
            <Setups
              bundles={bundles.filter(({ id }) => names.includes(id))}
              {...{ level, programs }}
            />
          </Fold>
        </Group>
      )}
      {preview.error && <Problem text={preview.error} />}
      {preview.data ? (
        <Changes repo={repo} wish={wish} preview={preview.data} />
      ) : (
        <div>
          <Button
            variant="main"
            busy={preview.busy}
            disabled={programs.length === 0 || (names.length === 0 && !installed)}
            onClick={show}
          >
            {preview.busy ? "Loading" : "Show the files"}
          </Button>
        </div>
      )}
    </div>
  );
}

type SetupsProps = { bundles: HarnessState["bundles"]; level: Level; programs: Environment[] };

/** A row for each agent of the chosen bundles, in each chosen program. */
function Setups({ bundles, level, programs }: SetupsProps) {
  const rows = programs.flatMap((program) =>
    bundles.flatMap(({ agents }) =>
      (agents[program] ?? []).map(({ id, levels }) => ({ program, id, setup: levels[level] })),
    ),
  );
  if (rows.length === 0) {
    return (
      <p className="text-quiet">
        Nothing that you chose has an agent of its own, so the level changes nothing there.
      </p>
    );
  }
  return (
    <section className="overflow-x-auto" aria-label="Models of the agents">
      <table className="w-full min-w-[640px] table-fixed border-t border-ink text-left">
        <thead>
          <tr className="h-10 border-b border-line text-quiet">
            <th scope="col" className="pr-4 font-normal">
              Agent
            </th>
            <th scope="col" className="pr-4 font-normal">
              Program
            </th>
            <th scope="col" className="w-[42%] pr-4 font-normal">
              Model
            </th>
            <th scope="col" className="w-[14%] pr-4 font-normal">
              Effort
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ program, id, setup }) => (
            <tr key={`${program} ${id}`} className="h-11 border-b border-line">
              <th scope="row" className="py-2 pr-4 font-[650] wrap-anywhere">
                {id}
              </th>
              <td className="pr-4">{PROGRAMS[program]}</td>
              <td className="pr-4">{setup ? <Code>{setup.model}</Code> : "As the session"}</td>
              <td className="pr-4">{setup?.effort ?? "As the session"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const WORDS: Record<HarnessChange["state"], string> = {
  new: "New",
  same: "Already right",
  update: "New version",
  remove: "Removed",
  yours: "You changed it",
  kept: "Yours stays",
  left: "Yours stays",
};

type ChangesProps = { repo: string; wish: object; preview: HarnessPreview };

function Changes({ repo, wish, preview: { changes, todo } }: ChangesProps) {
  // What somebody wrote is only replaced when a person chooses it.
  const [replace, setReplace] = useState<string[]>([]);
  const { busy, pull, error, send } = useSend(`repos/${repo}/harness`);
  const open = changes.filter(({ state }) => state !== "same");
  const mine = open.some(({ state }) => state === "yours");
  return (
    <Section
      className="mt-0"
      title={open.length === 0 ? "The repo has all of these files" : "What changes in the repo"}
    >
      {mine && (
        <p className="mb-3 text-quiet">Tick a file that you changed to replace it. Others stay.</p>
      )}
      <ul className="border-t border-ink">
        {open.map(({ name, state, content, diff }) => (
          <li key={name} className="flex items-start gap-3 border-b border-line">
            {state === "yours" ? (
              <input
                type="checkbox"
                className="mt-3.5"
                aria-label={`Replace ${name}`}
                checked={replace.includes(name)}
                onChange={(event) => setReplace(toggled(replace, name, event.target.checked))}
              />
            ) : (
              <span className="w-4 flex-none" />
            )}
            <LateFold
              className="min-w-0 flex-1"
              title={
                <>
                  <Code>{name}</Code>
                  <span className={state === "yours" ? "font-semibold" : "text-quiet"}>
                    {WORDS[state]}
                  </span>
                </>
              }
            >
              {() => <NewText {...{ name, diff, content }} />}
            </LateFold>
          </li>
        ))}
      </ul>
      {error && <Problem text={error} />}
      {pull ? (
        <>
          <PullDone pull={pull} />
          {todo.length > 0 && (
            <ul className="grid list-disc gap-1 pl-5">
              {todo.map((step) => (
                <li key={step}>
                  <Text>{step}</Text>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <Button
          variant="main"
          className="mt-4"
          busy={busy}
          onClick={() => send({ ...wish, replace })}
        >
          {busy ? "Opening" : "Open a pull request"}
        </Button>
      )}
    </Section>
  );
}
