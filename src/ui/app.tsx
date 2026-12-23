import { useEffect, useState } from "react";
import logoDark from "../../assets/logo/logo-dark.svg";
import logoLight from "../../assets/logo/logo-light.svg";
import { call, messageOf, useLoad } from "./api.js";
import { BackgroundView } from "./background.js";
import { Out, Problem, Skeleton } from "./parts.js";
import { AddRepo, RepoLink } from "./repos.js";
import { SettingsView } from "./settings.js";
import { SetupView } from "./setup.js";
import { StoryList, useStories } from "./stories.js";
import { freeRepos, type Spaces, spaceLink, WorkspaceForm, WorkspaceView } from "./workspaces.js";

/** What the page shows is in the part of the address after "#", so "back" and reload work. */
function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1));
  useEffect(() => {
    const change = () => setHash(location.hash.slice(1));
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return hash;
}

export function App() {
  const { data, error, reload } = useLoad<{ repos: string[] }>("repos");
  const [changed, setChanged] = useState<string[]>();
  const spaces = useLoad<Spaces>("workspaces");
  const [saved, setSaved] = useState<Spaces["workspaces"]>();
  const hash = useHash();
  const workspaces = saved ?? spaces.data?.workspaces;
  const repos = workspaces && (changed ?? data?.repos);
  const problem = error ?? spaces.error;
  // Removing a repo also takes it out of its workspace.
  const setRepos = (names: string[]) => {
    setChanged(names);
    const low = names.map((one) => one.toLowerCase());
    setSaved(
      workspaces?.map((one) => ({
        ...one,
        repos: one.repos.filter((repo) => low.includes(repo.toLowerCase())),
      })),
    );
  };
  // "#owner/name", "#owner/name/settings", "#w/workspace" or "#w/workspace/edit"
  const [owner, name = "", view = ""] = hash.split("/");
  const own = repos?.find((other) => other === `${owner}/${name}`);
  const workspace = own
    ? undefined
    : workspaces?.find((one) =>
        owner === "w" ? one.name === decode(name) : hash === "" && one === workspaces[0],
      );
  const repo =
    workspace || ["add", "daemon", "new"].includes(hash) ? undefined : (own ?? repos?.[0]);

  return (
    <>
      <header className="top">
        <h1>
          <picture>
            <source media="(prefers-color-scheme: dark)" srcSet={logoDark} />
            <img src={logoLight} alt="Forge" width="94" height="28" />
          </picture>
        </h1>
      </header>
      {!repos && (
        <main>
          {problem ? (
            <Problem
              text={problem}
              retry={() => {
                reload();
                spaces.reload();
              }}
            />
          ) : (
            <Skeleton rows={4} />
          )}
        </main>
      )}
      {repos && workspaces && (
        <div className="frame">
          <nav aria-label="Repos">
            {workspaces.map((one) => (
              <div key={one.name} className="space">
                <a
                  href={spaceLink(one.name)}
                  aria-current={one === workspace ? "page" : undefined}
                  className="name"
                >
                  {one.name}
                </a>
                {one.repos.map((name) => (
                  <RepoLink key={name} repo={name} selected={name === repo} />
                ))}
              </div>
            ))}
            {freeRepos(repos, workspaces).map((name) => (
              <RepoLink key={name} repo={name} selected={name === repo} />
            ))}
            <a
              href="#add"
              className="plus"
              aria-current={
                repo || workspace || hash === "daemon" || hash === "new" ? undefined : "page"
              }
            >
              Add a repo
            </a>
            <a
              href="#new"
              className="more-links"
              aria-current={hash === "new" ? "page" : undefined}
            >
              New workspace
            </a>
            <a href="#daemon" aria-current={hash === "daemon" ? "page" : undefined}>
              Background
            </a>
          </nav>
          <main>
            {hash === "daemon" ? (
              <BackgroundView />
            ) : hash === "new" || (workspace && view === "edit") ? (
              <WorkspaceForm
                key={hash}
                workspace={workspace}
                repos={repos}
                workspaces={workspaces}
                onSave={setSaved}
              />
            ) : workspace ? (
              <WorkspaceView key={workspace.name} workspace={workspace} />
            ) : repo ? (
              <Repo key={repo} repo={repo} view={view} onRemove={setRepos} />
            ) : (
              <AddRepo added={repos} onAdd={setChanged} />
            )}
          </main>
        </div>
      )}
    </>
  );
}

/** A person can type anything in the address. */
function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const VIEWS = [
  ["", "Stories"],
  ["setup", "Setup"],
  ["settings", "Settings"],
] as const;

type RepoProps = { repo: string; view: string; onRemove: (repos: string[]) => void };

function Repo({ repo, view, onRemove }: RepoProps) {
  const stories = useStories(repo);
  const [problem, setProblem] = useState<string>();
  const remove = () =>
    call<{ repos: string[] }>(`repos/${repo}`, "DELETE").then(
      ({ repos }) => onRemove(repos),
      (error) => setProblem(messageOf(error)),
    );
  return (
    <>
      <div className="heading">
        <h2>
          <Out href={`https://github.com/${repo}`}>{repo}</Out>
        </h2>
        <button type="button" className="plain" onClick={remove} title="Changes nothing on GitHub">
          Remove from list
        </button>
      </div>
      {problem && <Problem text={problem} />}
      <div className="tabs">
        {VIEWS.map(([path, name]) => (
          <a
            key={path}
            className="tab"
            href={`#${repo}${path && `/${path}`}`}
            aria-current={view === path ? "page" : undefined}
          >
            {name}
          </a>
        ))}
      </div>
      {view === "setup" ? (
        <SetupView repo={repo} />
      ) : view === "settings" ? (
        <SettingsView repo={repo} />
      ) : (
        <StoryList repo={repo} loaded={stories} />
      )}
    </>
  );
}
