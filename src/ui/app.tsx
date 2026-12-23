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
  const hash = useHash();
  const repos = changed ?? data?.repos;
  // "#owner/name" or "#owner/name/settings"
  const [owner, name, view = ""] = hash.split("/");
  const repo =
    hash === "add" || hash === "daemon"
      ? undefined
      : (repos?.find((other) => other === `${owner}/${name}`) ?? repos?.[0]);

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
        <main>{error ? <Problem text={error} retry={reload} /> : <Skeleton rows={4} />}</main>
      )}
      {repos && (
        <div className="frame">
          <nav aria-label="Repos">
            {repos.map((name) => (
              <RepoLink key={name} repo={name} selected={name === repo} />
            ))}
            <a
              href="#add"
              className="plus"
              aria-current={repo || hash === "daemon" ? undefined : "page"}
            >
              Add a repo
            </a>
            <a href="#daemon" aria-current={hash === "daemon" ? "page" : undefined}>
              Background
            </a>
          </nav>
          <main>
            {hash === "daemon" ? (
              <BackgroundView />
            ) : repo ? (
              <Repo key={repo} repo={repo} view={view} onRemove={setChanged} />
            ) : (
              <AddRepo added={repos} onAdd={setChanged} />
            )}
          </main>
        </div>
      )}
    </>
  );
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
