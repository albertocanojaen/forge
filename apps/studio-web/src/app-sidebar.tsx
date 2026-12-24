import type { Check } from "../../../src/github/checks.js";
import { useLoad } from "./api.js";
import { Icon } from "./components/icon.js";
import { Problem } from "./components/parts.js";
import { Computer, PlusRow, SidebarFrame, Signal, Space } from "./components/sidebar.js";
import { ThemeMenu } from "./components/theme-menu.js";
import { ADD_REPO, BACKGROUND, groupLink, NEW_GROUP, repoLink } from "./links.js";
import { has, useGroups, useRepos } from "./lists.js";
import { isWorking, needsYou, STATES, useStories } from "./repo/state.js";

type Props = {
  /** The part of the address after "#". */
  path: string;
  /** The repo of the screen, if it has one. */
  repo: string | undefined;
};

/** The path is decoded, and the name can have any letter but "/" and "#". */
const isIn = (path: string, group: string) =>
  decodeURIComponent(path).split("/")[2] === group && path.startsWith("/g/");

/** These have screens inside: one plan, or one file. */
const IN = /\/(plans|files)$/;

/** More are on the screen with all stories. */
const SESSIONS = 6;

export function AppSidebar({ path, repo: current }: Props) {
  const repos = useRepos();
  const groups = useGroups();
  const all = repos.data?.repos ?? [];
  const named = groups.data?.workspaces ?? [];
  const free = all.filter((repo) => !named.some((one) => has(one.repos, repo)));
  const error = repos.error ?? groups.error;
  const row = (repo: string, index: number) => (
    <RepoSpace
      key={repo}
      repo={repo}
      twice={all.filter((other) => other.split("/")[1] === repo.split("/")[1]).length > 1}
      open={current !== undefined && has([current], repo)}
      first={index === 0}
      path={path}
    />
  );
  return (
    <SidebarFrame
      start={current ? repoLink(current, "backlog") : ADD_REPO}
      computer={
        <Computer
          href={BACKGROUND}
          state={repos.error ? "Forge has stopped" : `Online, port ${location.port}`}
        />
      }
      theme={<ThemeMenu />}
    >
      {error && !repos.data && <Problem text={error} retry={repos.reload} />}
      {named.map(({ name, repos }) => (
        <section key={name} aria-label={name} className="mb-3.5 flex flex-col gap-0.5">
          <a
            href={groupLink(name)}
            aria-current={isIn(path, name) ? "page" : undefined}
            className="flex h-7 flex-none items-center px-2 text-[13px] text-quiet hover:underline aria-[current=page]:bg-selected aria-[current=page]:text-ink"
          >
            <span className="truncate">{name}</span>
          </a>
          {repos.map(row)}
        </section>
      ))}
      {free.map(row)}
      <PlusRow href={ADD_REPO}>New workspace</PlusRow>
      <PlusRow href={NEW_GROUP}>New group</PlusRow>
    </SidebarFrame>
  );
}

type RepoProps = { repo: string; twice: boolean; open: boolean; first: boolean; path: string };

function RepoSpace({ repo, twice, open, first, path }: RepoProps) {
  const stories = useStories(repo, open).data?.stories ?? [];
  const waiting = stories.filter(needsYou).length;
  const missing = useMissing(repo, open);
  const link = (view = "") => repoLink(repo, view);
  return (
    <Space
      name={twice ? repo : (repo.split("/")[1] ?? repo)}
      title={repo}
      href={link()}
      open={open}
      first={first}
      mark={
        <span className="ml-auto flex items-center gap-1.5 text-[13px] font-normal text-quiet">
          {stories.some(({ state }) => state === "running") && (
            <span title="An agent is working">
              <Icon name="again" size={14} className="motion-safe:animate-spin" />
            </span>
          )}
          {waiting > 0 && (
            <>
              <Signal />
              <span title={`${waiting} need you`}>{waiting}</span>
            </>
          )}
        </span>
      }
      rows={[
        { name: "Plans", href: link("plans") },
        { name: "Stories", href: link(), note: waiting > 0 ? `${waiting} need you` : undefined },
        { name: "Backlog", href: link("backlog") },
        { name: "Merge", href: link("merge") },
        { name: "Files", href: link("files") },
        {
          name: "Health",
          href: link("health"),
          note: missing > 0 ? `${missing} missing` : undefined,
          bad: true,
        },
        { name: "Settings", href: link("settings") },
      ]}
      sessions={stories
        .filter((story) => needsYou(story) || isWorking(story))
        .slice(0, SESSIONS)
        .map((story) => ({
          title: story.title,
          href: link(`s/${story.number}`),
          state: needsYou(story)
            ? `Needs you: ${STATES[story.state].toLowerCase()}`
            : STATES[story.state],
          needsYou: needsYou(story),
        }))}
      isCurrent={(href) =>
        href === `#${path}` || (IN.test(href) && `#${path}`.startsWith(`${href}/`))
      }
    />
  );
}

/** Asked only for the open repo, because one look is six questions to GitHub. */
function useMissing(repo: string, open: boolean) {
  const { data } = useLoad<{ checks: Check[] }>(`repos/${repo}/checks`, undefined, open);
  return data?.checks.filter(({ state }) => state === "missing").length ?? 0;
}
