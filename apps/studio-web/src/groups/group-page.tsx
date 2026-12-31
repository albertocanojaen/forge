import type { ReactNode } from "react";
import type { ListedPlan, RepoStories } from "../../../../src/server/app.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import {
  Empty,
  LINK,
  Loading,
  Page,
  PageHeader,
  Problem,
  Section,
  Tabs,
} from "../components/parts.js";
import { ADD_REPO, groupLink, planLink, repoLink } from "../links.js";
import { useGroups } from "../lists.js";
import { stateOf } from "../plans/plan-stack.js";
import { RepoPulls } from "../pulls/pulls-page.js";
import { LocalRuns } from "../repo/local-runs.js";
import { isWorking } from "../repo/state.js";
import { StoriesView } from "../repo/stories-view.js";

const TABS = [
  ["", "Stories"],
  ["plans", "Plans"],
  ["backlog", "Backlog"],
  ["pulls", "Pull requests"],
  ["insights", "Insights"],
  ["ask", "Ask"],
  ["agent", "Agent"],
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
      {data?.repos.map(({ repo }) => (
        <LocalRuns key={repo} repo={repo} showRepo />
      ))}
      <StoriesView stories={stories ?? []} showRepo />
    </>
  );
}

/** The same for each repo of the workspace, under its name. */
export const GroupPulls = ({ repos }: { repos: string[] }) =>
  repos.map((repo) => (
    <Section key={repo} title={repo}>
      <RepoPulls repo={repo} />
    </Section>
  ));

export const GroupPlans = ({ repos }: { repos: string[] }) =>
  repos.map((repo) => (
    <Section
      key={repo}
      title={repo}
      aside={
        <a href={repoLink(repo, "plans")} className={LINK} aria-label={`Plan for ${repo}`}>
          Open the plans
        </a>
      }
    >
      <RepoPlans repo={repo} />
    </Section>
  ));

function RepoPlans({ repo }: { repo: string }) {
  const { data, error, reload } = useLoad<{ plans: ListedPlan[] }>(`plans/${repo}`, () => 20);
  if (error) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading shape="rows" count={2}>{`Reading the plans of ${repo}`}</Loading>;
  if (data.plans.length === 0) return <p className="text-quiet">There is no plan yet.</p>;
  return (
    <ul className="border-t border-ink">
      {data.plans.map((plan) => (
        <li
          key={plan.id}
          className="flex min-h-11 items-center justify-between gap-4 border-b border-line"
        >
          <a href={planLink(repo, plan.id)} className="min-w-0 truncate font-[650] hover:underline">
            {plan.title}
          </a>
          <span className="flex-none text-quiet">{plan.done ? "Done" : stateOf(plan)}</span>
        </li>
      ))}
    </ul>
  );
}
