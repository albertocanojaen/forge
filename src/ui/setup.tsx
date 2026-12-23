import { useState } from "react";
import type { Check } from "../github/checks.js";
import type { Setup, SetupFile } from "../github/setup.js";
import { call, messageOf, useLoad } from "./api.js";
import { Command, Icon, Out, Problem, Skeleton, Text } from "./parts.js";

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
  const [choice, setChoice] = useState<{ work?: string; target?: string }>({});
  const query = new URLSearchParams(choice).toString();
  const setup = useLoad<Setup>(`repos/${repo}/setup${query && `?${query}`}`);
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
        {checks.data && <p className="quiet">{summaryOf(checks.data.checks)}</p>}
        <ul className="checks">
          {ORDER.flatMap((state) =>
            (checks.data?.checks ?? []).filter((check) => check.state === state),
          ).map((check) => (
            <CheckRow key={check.name} check={check} />
          ))}
        </ul>
      </section>
      <section>
        <h3>Files of Forge</h3>
        {setup.error && <Problem text={setup.error} retry={setup.reload} />}
        {!setup.data && !setup.error && <Skeleton rows={3} />}
        {(setup.data || choice.work) && (
          <BranchChoice
            key={`${choice.work}`}
            setup={setup.data}
            work={choice.work ?? setup.data?.defaultBranch ?? ""}
            onChoose={setChoice}
          />
        )}
        {setup.data && (
          <Files
            key={`${setup.data.base.branch} ${setup.data.base.sha}`}
            repo={repo}
            setup={setup.data}
          />
        )}
      </section>
    </>
  );
}

type BranchProps = {
  /** Nothing when the branch cannot be read. */
  setup: Setup | undefined;
  work: string;
  onChoose: (choice: { work?: string; target?: string }) => void;
};

/** Where the agents work from. The files must be there and on the default branch. */
function BranchChoice({ setup, work, onChoose }: BranchProps) {
  const [name, setName] = useState(work);
  const { suggested, defaultBranch, base } = setup ?? {};
  const other = defaultBranch !== undefined && work !== defaultBranch;
  return (
    <div className="form branch">
      <form
        className="inline"
        onSubmit={(event) => {
          event.preventDefault();
          onChoose({ work: name.trim() });
        }}
      >
        <label>
          Branch where the work happens
          <input
            className="code"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <button type="submit" disabled={name.trim() === work}>
          Use this branch
        </button>
      </form>
      {suggested && (
        <p>
          Most of the newest pull requests go to <code>{suggested}</code>.{" "}
          <button type="button" onClick={() => onChoose({ work: suggested })}>
            Work from {suggested}
          </button>
        </p>
      )}
      {other && (
        <fieldset>
          <legend>Open the pull request to</legend>
          <p className="quiet">
            The files must be on both branches: GitHub starts Forge from{" "}
            <code>{defaultBranch}</code>, and a run takes its settings from <code>{work}</code>.
          </p>
          {[work, defaultBranch].map((branch) => (
            <label key={branch} className="pick">
              <input
                type="radio"
                name="target"
                checked={base?.branch === branch}
                onChange={() => onChoose({ work, target: branch })}
              />
              {branch}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** What a person must do comes first. */
const ORDER = ["missing", "unknown", "ok"] as const;

function summaryOf(checks: Check[]) {
  const [missing, unknown] = ORDER.map(
    (state) => checks.filter((check) => check.state === state).length,
  );
  if (!missing && !unknown) return "Everything is ready.";
  const parts = [
    missing && `${missing} missing`,
    unknown &&
      `${unknown} that Forge cannot see, so look at ${unknown === 1 ? "it" : "them"} on GitHub`,
  ];
  return `${parts.filter(Boolean).join(", and ")}.`;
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
            {command && <Command>{command}</Command>}
          </>
        )}
      </div>
    </li>
  );
}

const FILE_WORDS = { new: "New", same: "Already right", different: "Replaces your file" };

function Files({ repo, setup }: { repo: string; setup: Setup }) {
  const { files, found, todo, base, work } = setup;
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
                <Icon name="open" />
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
          onClick={() => send({ base, paths, work })}
        >
          {busy
            ? "Opening…"
            : paths.length === 0
              ? "Choose a file to add"
              : `Open a pull request with ${count(paths.length)}`}
        </button>
      )}
      <details className="fold todo">
        <summary>
          <Icon name="open" />
          What is left to do after that
        </summary>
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
