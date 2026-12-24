import { useEffect, useRef, useState } from "react";
import { call, messageOf, useLoad } from "./api.js";
import { AutopilotView } from "./autopilot.js";
import { BackgroundView } from "./background.js";
import { BacklogView } from "./backlog.js";
import { FilePanel, FileView } from "./files.js";
import { HarnessView } from "./harness.js";
import { MergesView } from "./merges.js";
import { NewProject } from "./new-project.js";
import { Icon, Out, Problem, Skeleton, Tabs } from "./parts.js";
import { PlanView } from "./plan.js";
import { remember, remembered } from "./remember.js";
import { AddRepo, RepoLink } from "./repos.js";
import { SettingsView } from "./settings.js";
import { SetupView } from "./setup.js";
import { StoryList, useStories } from "./stories.js";
import { NewTemplate } from "./template-desk.js";
import { Logo, ThemeChoice } from "./theme.js";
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
  // Only on a small screen, where the list would push the page down.
  const [menu, setMenu] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page closes the list.
  useEffect(() => setMenu(false), [hash]);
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
  const [owner, name = "", view = "", ...rest] = hash.split("/");
  const own = repos?.find((other) => other === `${owner}/${name}`);
  // "#project/2" is the second draft.
  const page = own || (name && owner !== "project" && owner !== "template") ? "" : owner;
  const workspace = own
    ? undefined
    : workspaces?.find((one) =>
        owner === "w" ? one.name === decode(name) : hash === "" && one === workspaces[0],
      );
  const repo =
    workspace || ["add", "daemon", "new", "project", "template"].includes(page ?? "")
      ? undefined
      : (own ?? repos?.[0]);

  return (
    <div className="frame">
      <div className="side">
        <header className="top">
          <h1>
            <Logo />
          </h1>
          {repos && (
            <button
              type="button"
              className="menu"
              aria-expanded={menu}
              aria-controls="repos"
              onClick={() => setMenu(!menu)}
            >
              Repos
            </button>
          )}
        </header>
        {repos && workspaces && (
          <nav id="repos" aria-label="Repos" className={menu ? "open" : undefined}>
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
                repo || workspace || ["daemon", "new", "project", "template"].includes(page ?? "")
                  ? undefined
                  : "page"
              }
            >
              <Icon name="plus" />
              Add a repo
            </a>
            <a
              href="#project"
              className="more-links"
              aria-current={page === "project" ? "page" : undefined}
            >
              <Icon name="plus" />
              New project
            </a>
            <a
              href="#new"
              className="more-links"
              aria-current={hash === "new" ? "page" : undefined}
            >
              <Icon name="plus" />
              New workspace
            </a>
            <div className="foot">
              <a href="#daemon" aria-current={hash === "daemon" ? "page" : undefined}>
                Background
              </a>
              <ThemeChoice />
            </div>
          </nav>
        )}
      </div>
      {repo && repos && workspaces ? (
        <Repo
          key={repo}
          repo={repo}
          view={view}
          path={rest.map(decode).join("/")}
          onRemove={setRepos}
        />
      ) : (
        <main>
          {!repos || !workspaces ? (
            problem ? (
              <Problem
                text={problem}
                retry={() => {
                  reload();
                  spaces.reload();
                }}
              />
            ) : (
              <Skeleton rows={4} />
            )
          ) : hash === "daemon" ? (
            <BackgroundView />
          ) : page === "project" ? (
            <NewProject onAdd={setChanged} plan={name || undefined} />
          ) : page === "template" ? (
            <NewTemplate plan={name || undefined} />
          ) : hash === "new" || (workspace && view === "edit") ? (
            <WorkspaceForm
              key={hash}
              workspace={workspace}
              repos={repos}
              workspaces={workspaces}
              onSave={setSaved}
            />
          ) : workspace ? (
            <WorkspaceView key={workspace.name} workspace={workspace} view={view} />
          ) : (
            <AddRepo added={repos} onAdd={setChanged} />
          )}
        </main>
      )}
    </div>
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
  ["backlog", "Backlog"],
  ["merge", "Merge"],
  ["plan", "Plan"],
  ["harness", "Harness"],
  ["setup", "Setup"],
  ["settings", "Settings"],
] as const;

type RepoProps = {
  repo: string;
  view: string;
  /** Of the file, when `view` is "files", or the number of a plan. */
  path: string;
  onRemove: (repos: string[]) => void;
};

/** With less room the files are over the page. The same width is in `files.css`. */
const WIDE = "(min-width: 75rem)";

function Repo({ repo, view, path, onRemove }: RepoProps) {
  const stories = useStories(repo);
  const [files, setFiles] = useState(
    () => matchMedia(WIDE).matches && remembered("files") !== "closed",
  );
  const opener = useRef<HTMLButtonElement>(null);
  const show = (open: boolean) => {
    setFiles(open);
    if (!open) opener.current?.focus();
    if (matchMedia(WIDE).matches) remember("files", open ? "open" : "closed");
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page closes the files.
  useEffect(() => {
    if (!matchMedia(WIDE).matches) setFiles(false);
  }, [view, path]);
  useEffect(() => {
    const wide = matchMedia(WIDE);
    const change = () => setFiles(wide.matches && remembered("files") !== "closed");
    wide.addEventListener("change", change);
    return () => wide.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (!files) return;
    const close = ({ key }: KeyboardEvent) => {
      if (key !== "Escape" || matchMedia(WIDE).matches) return;
      setFiles(false);
      opener.current?.focus();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [files]);
  const file = view === "files" && path ? path : undefined;
  return (
    <>
      <main>
        <div className="heading">
          <h2>
            <Out href={`https://github.com/${repo}`}>{repo}</Out>
          </h2>
          <button
            type="button"
            ref={opener}
            className="with-icon"
            aria-expanded={files}
            aria-controls="files"
            onClick={() => show(!files)}
          >
            <Icon name="panel" />
            Files
          </button>
        </div>
        <Tabs views={VIEWS} view={view} link={(path) => `#${repo}${path && `/${path}`}`} />
        {file ? (
          <FileView key={file} repo={repo} path={file} />
        ) : view === "setup" ? (
          <SetupView repo={repo} />
        ) : view === "harness" ? (
          <HarnessView repo={repo} />
        ) : view === "settings" ? (
          <>
            <SettingsView repo={repo} />
            <Remove repo={repo} onRemove={onRemove} />
          </>
        ) : view === "plan" ? (
          <PlanView repo={repo} plan={path || undefined} />
        ) : view === "merge" ? (
          <MergesView repo={repo} />
        ) : view === "backlog" ? (
          <>
            <BacklogView path={`repos/${repo}/backlog`} stories={`#${repo}`} />
            <AutopilotView repo={repo} />
          </>
        ) : (
          <StoryList repo={repo} loaded={stories} />
        )}
      </main>
      {files && (
        <FilePanel
          repo={repo}
          current={file}
          focus={!matchMedia(WIDE).matches}
          onClose={() => show(false)}
        />
      )}
    </>
  );
}

function Remove({ repo, onRemove }: Pick<RepoProps, "repo" | "onRemove">) {
  const [problem, setProblem] = useState<string>();
  const remove = () =>
    call<{ repos: string[] }>(`repos/${repo}`, "DELETE").then(
      ({ repos }) => onRemove(repos),
      (error) => setProblem(messageOf(error)),
    );
  return (
    <section className="apart">
      <h3>Remove from this page</h3>
      <p className="quiet">
        The repo leaves this list and its workspace. Nothing changes on GitHub, and you can add it
        again.
      </p>
      {problem && <Problem text={problem} />}
      <button type="button" onClick={remove}>
        Remove from list
      </button>
    </section>
  );
}
