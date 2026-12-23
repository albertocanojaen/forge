import { useState } from "react";
import { call, messageOf, useLoad } from "./api.js";
import { Icon, Problem, Skeleton } from "./parts.js";
import { isWorking, needYou, type Stories } from "./stories.js";

export function RepoLink({ repo, selected }: { repo: string; selected: boolean }) {
  // Seldom, because it is one more question to GitHub for every repo.
  const { data } = useLoad<Stories>(`repos/${repo}/stories`, (found) =>
    isWorking(found?.stories ?? []) ? 60 : 300,
  );
  const count = needYou(data?.stories ?? []);
  const running = data?.stories.some(({ state }) => state === "running");
  const [owner, name] = repo.split("/");
  return (
    <a href={`#${repo}`} aria-current={selected ? "page" : undefined}>
      <span className="grow">
        <span className="quiet">{owner}/</span>
        <wbr />
        {name}
      </span>
      {running && (
        <span className="busy" title="An agent is working">
          <Icon name="running" />
        </span>
      )}
      {count > 0 && (
        <span className="count" title={`${count} need you`}>
          {count}
        </span>
      )}
    </a>
  );
}

type Available = { repos: { name: string; private: boolean }[] };

/** Choose from the repos of the login, or type the name of another one. */
export function AddRepo({ added, onAdd }: { added: string[]; onAdd: (repos: string[]) => void }) {
  const { data, error, reload } = useLoad<Available>("available");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState("");
  const has = new Set(added.map((name) => name.toLowerCase()));
  const wanted = text.trim().toLowerCase();
  const found = (data?.repos ?? []).filter(({ name }) => name.toLowerCase().includes(wanted));
  const typed =
    /^[\w.-]+\/[\w.-]+$/.test(text.trim()) &&
    !found.some(({ name }) => name.toLowerCase() === wanted);
  const shown = [...(typed ? [{ name: text.trim(), private: false }] : []), ...found.slice(0, 30)];

  async function add(name: string) {
    setBusy(name);
    setProblem(undefined);
    try {
      const { repos } = await call<{ repos: string[] }>(`repos/${name}`, "PUT");
      onAdd(repos);
      location.hash = name;
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="add">
      <h2>Add a repo</h2>
      {added.length === 0 && (
        <p className="quiet">
          Forge lets an agent work on an issue and opens a pull request with proof for each
          criterion. Add the first repo to begin. This changes nothing on GitHub. No repo yet?{" "}
          <a href="#project">Start a new project</a>.
        </p>
      )}
      <label>
        Find a repo, or type owner/name
        <input
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      {problem && <Problem text={problem} />}
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={5} />}
      {data && shown.length === 0 && (
        <p className="quiet">No repo of your login has this in its name. Type the full name.</p>
      )}
      <ul className="choices">
        {shown.map(({ name, private: hidden }) => (
          <li key={name}>
            <span>
              {name} {hidden && <span className="quiet">private</span>}
            </span>
            {has.has(name.toLowerCase()) ? (
              <span className="quiet">Added</span>
            ) : (
              <button
                type="button"
                disabled={busy !== ""}
                onClick={() => add(name)}
                aria-label={`Add ${name}`}
              >
                {busy === name ? "Adding…" : "Add"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
