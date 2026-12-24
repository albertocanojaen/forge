import { useState } from "react";
import type { Choice, Environment, HarnessChange } from "../core/harness.js";
import type { HarnessPreview, HarnessState } from "../github/harness.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem, Skeleton, Text } from "./parts.js";
import { PullDone, useSend } from "./setup.js";

const PROGRAMS: Record<Environment, string> = {
  "claude-code": "Claude Code",
  copilot: "Copilot in an editor",
  "copilot-cli": "Copilot CLI",
  opencode: "OpenCode",
};

export function HarnessView({ repo }: { repo: string }) {
  const [from, setFrom] = useState<string>();
  const query = from === undefined ? "" : `?from=${encodeURIComponent(from)}`;
  const { data, error, loading, reload } = useLoad<HarnessState>(`repos/${repo}/harness${query}`);
  return (
    <section>
      <div className="heading">
        <h3>What your agents get</h3>
        <button type="button" className="plain" onClick={reload} disabled={loading}>
          {loading ? "Loading…" : "Load again"}
        </button>
      </div>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={4} />}
      {data && <Bundles key={`${data.base.sha} ${data.commit}`} repo={repo} state={data} />}
      {(data || error) && (
        <Catalog key={data?.source} source={data?.source ?? from ?? ""} onChoose={setFrom} />
      )}
    </section>
  );
}

function Catalog({ source, onChoose }: { source: string; onChoose: (source: string) => void }) {
  const [name, setName] = useState(source);
  return (
    <details className="fold todo">
      <summary>
        <Icon name="open" />
        Use another catalog
      </summary>
      <form
        className="form inline"
        onSubmit={(event) => {
          event.preventDefault();
          onChoose(name.trim());
        }}
      >
        <label>
          Repo of the catalog
          <input
            className="code"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="owner/name"
            required
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <button type="submit" disabled={name.trim() === source}>
          Use this catalog
        </button>
      </form>
    </details>
  );
}

const toggled = <T,>(all: T[], one: T, on: boolean) =>
  on ? [...all, one] : all.filter((other) => other !== one);

function Bundles({ repo, state }: { repo: string; state: HarnessState }) {
  const { base, bundles, commit, found, installed, source, version } = state;
  const [programs, setPrograms] = useState<Environment[]>(
    installed?.choice.environments ?? (found.length > 0 ? found : ["claude-code"]),
  );
  const [chosen, setChosen] = useState<Choice["bundles"]>(installed?.choice.bundles ?? {});
  const [preview, setPreview] = useState<{ busy?: boolean; data?: HarnessPreview; error?: string }>(
    {},
  );
  const names = Object.keys(chosen);
  const change = (next: Choice["bundles"]) => {
    setChosen(next);
    setPreview({});
  };
  const wish = { base, commit, choice: { source, environments: programs, bundles: chosen } };
  const show = async () => {
    setPreview({ busy: true });
    try {
      const path = `repos/${repo}/harness/check`;
      setPreview({ data: await call<HarnessPreview>(path, "POST", wish) });
    } catch (error) {
      setPreview({ error: messageOf(error) });
    }
  };
  return (
    <div className="form">
      {installed && !installed.newest && (
        <p className="note" role="status">
          Version {version} is there. This repo has {installed.version || "another one"}. Show the
          files to take it.
        </p>
      )}
      <fieldset>
        <legend>Programs that people use here</legend>
        {(Object.keys(PROGRAMS) as Environment[]).map((one) => (
          <label key={one} className="pick">
            <input
              type="checkbox"
              checked={programs.includes(one)}
              onChange={(event) => {
                setPrograms(toggled(programs, one, event.target.checked));
                setPreview({});
              }}
            />
            {PROGRAMS[one]}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Steps of the work</legend>
        {bundles.map(({ id, step, description, conflicts, mcps }) => {
          const on = Object.hasOwn(chosen, id);
          const other = conflicts.find((one) => names.includes(one));
          const servers = chosen[id]?.mcps ?? [];
          return (
            <div key={id} className="bundle">
              <label className="pick">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && other !== undefined}
                  onChange={() => {
                    const { [id]: _, ...rest } = chosen;
                    change(on ? rest : { ...rest, [id]: { mcps: [] } });
                  }}
                />
                <span>
                  {step}
                  <span className="quiet"> {description}</span>
                  {other && !on && <span className="quiet">. Not together with {other}</span>}
                </span>
              </label>
              {on &&
                mcps.map((mcp) => (
                  <label key={mcp.id} className="pick server">
                    <input
                      type="checkbox"
                      checked={servers.includes(mcp.id)}
                      onChange={(event) =>
                        change({
                          ...chosen,
                          [id]: { mcps: toggled(servers, mcp.id, event.target.checked) },
                        })
                      }
                    />
                    <span>
                      With {mcp.id}
                      <span className="quiet"> {mcp.description}</span>
                    </span>
                  </label>
                ))}
            </div>
          );
        })}
      </fieldset>
      {preview.error && <Problem text={preview.error} />}
      {preview.data ? (
        <Changes repo={repo} wish={wish} preview={preview.data} />
      ) : (
        <button
          type="button"
          className="main"
          disabled={preview.busy || programs.length === 0 || (names.length === 0 && !installed)}
          onClick={show}
        >
          {preview.busy ? "Loading…" : "Show the files"}
        </button>
      )}
    </div>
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
    <>
      <h4>{open.length === 0 ? "The repo has all of these files" : "What changes in the repo"}</h4>
      {mine && <p className="quiet">Tick a file that you changed to replace it. Others stay.</p>}
      <ul className="stories">
        {open.map(({ name, state, content, diff }) => (
          <li key={name} className="story file">
            {state === "yours" ? (
              <input
                type="checkbox"
                aria-label={`Replace ${name}`}
                checked={replace.includes(name)}
                onChange={(event) => setReplace(toggled(replace, name, event.target.checked))}
              />
            ) : (
              <span />
            )}
            <details>
              <summary>
                <span className="title">{name}</span>
                <span className={state === "yours" ? "check" : "quiet"}>{WORDS[state]}</span>
                <Icon name="open" />
              </summary>
              {(diff ?? content) && <pre>{diff ?? content}</pre>}
            </details>
          </li>
        ))}
      </ul>
      {error && <Problem text={error} />}
      {pull ? (
        <>
          <PullDone pull={pull} />
          {todo.length > 0 && (
            <ul>
              {todo.map((step) => (
                <li key={step}>
                  <Text>{step}</Text>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <button
          type="button"
          className="main"
          disabled={busy}
          onClick={() => send({ ...wish, replace })}
        >
          {busy ? "Opening…" : "Open a pull request"}
        </button>
      )}
    </>
  );
}
