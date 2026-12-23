import { useState } from "react";
import type { Check } from "../github/checks.js";
import type { Setup, SetupFile } from "../github/setup.js";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton, Text } from "./parts.js";

export type Pull = { number: number; url: string };

export const PullDone = ({ pull }: { pull: Pull }) => (
  <p className="done" role="status">
    <Icon name="review" />
    <span>
      <Out href={pull.url}>Pull request #{pull.number}</Out> is open. It counts after you merge it.
    </span>
  </p>
);

/** Sends one request that opens a pull request. */
export function useSend(path: string) {
  const [state, setState] = useState<{ busy?: boolean; pull?: Pull; error?: string }>({});
  const send = async (body: unknown) => {
    setState({ busy: true });
    try {
      setState({ pull: await call<Pull>(path, "POST", body) });
    } catch (error) {
      setState({ error: messageOf(error) });
    }
  };
  return { ...state, send };
}

export function SetupView({ repo }: { repo: string }) {
  const checks = useLoad<{ checks: Check[] }>(`repos/${repo}/checks`);
  const setup = useLoad<Setup>(`repos/${repo}/setup`);
  return (
    <>
      <section>
        <div className="heading">
          <h3>What this repo needs</h3>
          <button type="button" className="plain" onClick={checks.reload} disabled={checks.loading}>
            {checks.loading ? "Checking…" : "Check again"}
          </button>
        </div>
        {checks.error && <Problem text={checks.error} retry={checks.reload} />}
        {!checks.data && !checks.error && <Skeleton rows={6} />}
        <ul className="checks">
          {checks.data?.checks.map((check) => (
            <CheckRow key={check.name} check={check} />
          ))}
        </ul>
      </section>
      <section>
        <h3>Files of Forge</h3>
        {setup.error && <Problem text={setup.error} retry={setup.reload} />}
        {!setup.data && !setup.error && <Skeleton rows={3} />}
        {setup.data && <Files key={setup.data.base.sha} repo={repo} setup={setup.data} />}
      </section>
    </>
  );
}

const WORDS = { ok: "Ready", missing: "Missing", unknown: "Cannot see" };

function CheckRow({ check: { name, state, help, command, url } }: { check: Check }) {
  return (
    <li>
      <span className={`state ${state === "ok" ? "review" : state === "missing" ? "stopped" : ""}`}>
        <Icon name={state === "ok" ? "review" : state === "missing" ? "stopped" : "waiting"} />
        {WORDS[state]}
      </span>
      <div>
        <p>{name}</p>
        {state !== "ok" && (
          <>
            <p className="quiet">
              {state === "unknown" && "Your login may not look at this. "}
              {help} {url && <Out href={url}>Open on GitHub</Out>}
            </p>
            {command && <code className="command">{command}</code>}
          </>
        )}
      </div>
    </li>
  );
}

const FILE_WORDS = { new: "New", same: "Already right", different: "Replaces your file" };

function Files({ repo, setup }: { repo: string; setup: Setup }) {
  const { files, found, todo, base } = setup;
  // A file that somebody wrote is only replaced when a person chooses it.
  const [paths, setPaths] = useState(
    files.filter(({ state }) => state === "new").map(({ path }) => path),
  );
  const { busy, pull, error, send } = useSend(`repos/${repo}/setup`);
  if (files.every(({ state }) => state === "same")) {
    return <p className="quiet">All files are there, and they are those of this version.</p>;
  }
  const choose = ({ path }: SetupFile, on: boolean) =>
    setPaths((old) => (on ? [...old, path] : old.filter((other) => other !== path)));
  return (
    <div className="form">
      <p className="quiet">
        Found in <code>{base.branch}</code>: {found.join(". ")}.
      </p>
      <ul className="stories">
        {files.map((file) => (
          <li key={file.path} className="story file">
            <input
              type="checkbox"
              aria-label={`Add ${file.path}`}
              checked={paths.includes(file.path)}
              disabled={file.state === "same"}
              onChange={(event) => choose(file, event.target.checked)}
            />
            <details>
              <summary>
                <span className="title">{file.path}</span>
                <span className={file.state === "different" ? "check" : "quiet"}>
                  {FILE_WORDS[file.state]}
                </span>
              </summary>
              <pre>{file.diff ?? file.content}</pre>
            </details>
          </li>
        ))}
      </ul>
      {error && <Problem text={error} />}
      {pull ? (
        <PullDone pull={pull} />
      ) : (
        <button
          type="button"
          className="main"
          disabled={busy || paths.length === 0}
          onClick={() => send({ base, paths })}
        >
          {busy
            ? "Opening…"
            : paths.length === 0
              ? "Choose a file to add"
              : `Open a pull request with ${count(paths.length)}`}
        </button>
      )}
      <details className="todo">
        <summary>What is left to do after that</summary>
        <ol>
          {todo.map((step) => (
            <li key={step}>
              <Text>{step}</Text>
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

const count = (files: number) => (files === 1 ? "1 file" : `${files} files`);
