import type { ReactNode } from "react";
import type { RepoStories } from "../../../../src/server/app.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Empty, Loading, Page, PageHeader, Problem, Tabs } from "../components/parts.js";
import { ADD_REPO, groupLink } from "../links.js";
import { useGroups } from "../lists.js";
import { isWorking } from "../repo/state.js";
import { StoriesView } from "../repo/stories-view.js";

const TABS = [
  ["", "Stories"],
  ["backlog", "Backlog"],
  ["insights", "Insights"],
] as const;

type Props = {
  name: string;
  view: string;
  children: ReactNode | ((repos: string[]) => ReactNode);
};

/** A workspace: the repos of one product. "Group" is its name in this code. */
export function GroupPage({ name, view, children }: Props) {
  const { data, error, reload } = useGroups();
  const group = data?.workspaces.find((one) => one.name === name);
  if (!group) {
    return (
      <Page>
        <PageHeader title={name} {...(data && { intro: "There is no such workspace any more." })} />
        {error && <Problem text={error} retry={reload} />}
        {!data && !error && <Loading shape="tiles">Reading the workspace</Loading>}
      </Page>
    );
  }
  const { repos, parallel } = group;
  return (
    <Page>
      <PageHeader
        title={name}
        intro={`${repos.length === 1 ? "1 repo" : `${repos.length} repos`}, up to ${parallel} ${parallel === 1 ? "run" : "runs"} at once`}
      >
        <Button asChild>
          <a href={groupLink(name, "edit")}>Edit workspace</a>
        </Button>
      </PageHeader>
      <Tabs tabs={TABS} view={view} link={(path) => groupLink(name, path)} />
      {repos.length === 0 ? (
        <Empty text="No repo is in this workspace yet. Add one that you have, or start a new project.">
          <Button asChild variant="main">
            <a href={ADD_REPO}>Add a repo</a>
          </Button>
        </Empty>
      ) : typeof children === "function" ? (
        children(repos)
      ) : (
        children
      )}
    </Page>
  );
}

export function GroupStories({ name }: { name: string }) {
  const { data, error, reload } = useLoad<{ repos: RepoStories[] }>(
    `stories?workspace=${encodeURIComponent(name)}`,
    (found) => (found?.repos.some(({ stories }) => stories.some(isWorking)) ? 5 : 10),
  );
  const stories = data?.repos.flatMap(({ repo, stories }) =>
    stories.map((story) => ({ ...story, repo })),
  );
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading shape="tiles">Reading the stories</Loading>}
      {data?.repos.map(
        ({ repo, error }) =>
          error && <Problem key={repo} text={`${repo}: ${error}`} retry={reload} />,
      )}
      {stories?.length === 0 && (
        <Empty text="No story has started in these repos yet.">
          <Button asChild variant="main">
            <a href={groupLink(name, "backlog")}>Choose issues to start</a>
          </Button>
        </Empty>
      )}
      <StoriesView stories={stories ?? []} showRepo />
    </>
  );
}
