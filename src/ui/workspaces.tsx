import { useState } from "react";
import type { RepoStories } from "../server/app.js";
import type { Workspace } from "../server/repo-list.js";
import { call, messageOf, useLoad } from "./api.js";
import { BacklogView } from "./backlog.js";
import { Problem, Skeleton, Tabs } from "./parts.js";
import { isWorking, StoryGroups } from "./stories.js";

export type Spaces = { workspaces: Workspace[] };

/** "#w/NAME" or "#w/NAME/edit". No owner on GitHub can be mixed up with it, see `App`. */
export const spaceLink = (name: string, view = "") =>
  `#w/${encodeURIComponent(name)}${view && `/${view}`}`;

const has = (repos: string[], repo: string) =>
  repos.some((other) => other.toLowerCase() === repo.toLowerCase());

/** The repos that are in no workspace. */
export const freeRepos = (repos: string[], workspaces: Workspace[]) =>
  repos.filter((repo) => !workspaces.some((one) => has(one.repos, repo)));

const VIEWS = [
  ["", "Stories"],
  ["backlog", "Backlog"],
] as const;

export function WorkspaceView({ workspace, view }: { workspace: Workspace; view: string }) {
  const { name, repos, parallel } = workspace;
  return (
    <>
      <div className="heading">
        <h2>{name}</h2>
        <a href={spaceLink(name, "edit")} className="button">
          Edit workspace
        </a>
      </div>
      <p className="quiet">
        {repos.length === 1 ? "1 repo" : `${repos.length} repos`}, up to {parallel}{" "}
        {parallel === 1 ? "run" : "runs"} at once
      </p>
      <Tabs views={VIEWS} view={view} link={(path) => spaceLink(name, path)} />
      {repos.length === 0 ? (
        <div className="empty">
          <h3>No repos in this workspace</h3>
          <p>Choose the repos that belong to it, and their stories show up here together.</p>
          <a href={spaceLink(name, "edit")}>Choose repos</a>
        </div>
      ) : view === "backlog" ? (
        <BacklogView
          path={`backlog?workspace=${encodeURIComponent(name)}`}
          stories={spaceLink(name)}
        />
      ) : (
        <AllStories name={name} />
      )}
    </>
  );
}

function AllStories({ name }: { name: string }) {
  const { data, error, reload } = useLoad<{ repos: RepoStories[] }>(
    `stories?workspace=${encodeURIComponent(name)}`,
    (found) => (found?.repos.some(({ stories }) => isWorking(stories)) ? 20 : 120),
  );
  const stories = data?.repos.flatMap(({ repo, stories }) =>
    stories.map((story) => ({ ...story, repo })),
  );
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={4} />}
      {data?.repos.map(
        ({ repo, error }) => error && <Problem key={repo} text={`${repo}: ${error}`} />,
      )}
      {stories?.length === 0 && (
        <div className="empty">
          <h3>No stories yet</h3>
          <p>
            Choose issues in the <a href={spaceLink(name, "backlog")}>backlog</a> to start the first
            runs.
          </p>
        </div>
      )}
      <StoryGroups stories={stories ?? []} showRepo onStop={reload} />
    </>
  );
}

type FormProps = {
  /** Nothing for a new one. */
  workspace?: Workspace | undefined;
  repos: string[];
  workspaces: Workspace[];
  onSave: (workspaces: Workspace[]) => void;
};

export function WorkspaceForm({ workspace, repos, workspaces, onSave }: FormProps) {
  const [name, setName] = useState(workspace?.name ?? "");
  const [chosen, setChosen] = useState(workspace?.repos ?? []);
  const [parallel, setParallel] = useState(String(workspace?.parallel ?? 2));
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function send(method: "PUT" | "DELETE", body: unknown, next: string) {
    setBusy(true);
    setProblem(undefined);
    try {
      onSave((await call<Spaces>("workspaces", method, body)).workspaces);
      location.hash = next;
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  }
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        const saved = { name: name.trim(), repos: chosen, parallel: Number(parallel) };
        send("PUT", { workspace: saved, was: workspace?.name }, spaceLink(saved.name));
      }}
    >
      <h2>{workspace ? `Edit ${workspace.name}` : "New workspace"}</h2>
      <label>
        Name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={60}
          pattern="[^\/#]+"
          title='A name without "/" and "#"'
          autoComplete="off"
        />
      </label>
      <label>
        Runs at once
        <input
          type="number"
          className="short"
          min={1}
          max={20}
          required
          value={parallel}
          onChange={(event) => setParallel(event.target.value)}
        />
        <span className="quiet">How many agents may work in this workspace at the same time.</span>
      </label>
      <fieldset>
        <legend>Repos</legend>
        {repos.length === 0 && (
          <p className="quiet">
            There are no repos yet. Save the workspace, then <a href="#add">add a repo</a>.
          </p>
        )}
        <ul className="choices">
          {repos.map((repo) => {
            const other = workspaces.find(
              (one) => one.name !== workspace?.name && has(one.repos, repo),
            );
            return (
              <li key={repo}>
                <label className="pick">
                  <input
                    type="checkbox"
                    checked={has(chosen, repo)}
                    onChange={({ target }) =>
                      setChosen((old) =>
                        target.checked
                          ? [...old, repo]
                          : old.filter((one) => one.toLowerCase() !== repo.toLowerCase()),
                      )
                    }
                  />
                  {repo}
                </label>
                {other && <span className="quiet">moves from {other.name}</span>}
              </li>
            );
          })}
        </ul>
      </fieldset>
      {problem && <Problem text={problem} />}
      <div className="links">
        <button type="submit" className="main" disabled={busy}>
          {busy ? "Saving…" : "Save workspace"}
        </button>
        {workspace && (
          <button
            type="button"
            disabled={busy}
            title="Its repos stay in the list, and nothing changes on GitHub"
            onClick={() => send("DELETE", { name: workspace.name }, "")}
          >
            Remove workspace
          </button>
        )}
      </div>
    </form>
  );
}
