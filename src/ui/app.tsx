import { useEffect, useState } from "react";
import { call, messageOf, useLoad } from "./api.js";
import { Out, Problem, Skeleton } from "./parts.js";
import { AddRepo, RepoLink } from "./repos.js";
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
  const repo = hash === "add" ? undefined : (repos?.find((name) => name === hash) ?? repos?.[0]);

  return (
    <>
      <header className="top">
        <h1>Forge</h1>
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
            <a href="#add" className="plus" aria-current={repo ? undefined : "page"}>
              Add a repo
            </a>
          </nav>
          <main>
            {repo ? (
              <Repo key={repo} repo={repo} onRemove={setChanged} />
            ) : (
              <AddRepo added={repos} onAdd={setChanged} />
            )}
          </main>
        </div>
      )}
    </>
  );
}

function Repo({ repo, onRemove }: { repo: string; onRemove: (repos: string[]) => void }) {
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
      <StoryList repo={repo} loaded={stories} />
    </>
  );
}
