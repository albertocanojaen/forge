import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useLocation,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { AppSidebar } from "./app-sidebar.js";
import { BackgroundPage } from "./background-page.js";
import { BacklogPage } from "./backlog/backlog-page.js";
import { BacklogView } from "./backlog/backlog-view.js";
import { Button } from "./components/button.js";
import { Loading, Page, PageHeader } from "./components/parts.js";
import { Shell } from "./components/shell.js";
import { ConfigTabs } from "./config/config-tabs.js";
import { KeysPage } from "./config/keys-page.js";
import { LocalPage } from "./config/local-page.js";
import { RemovePage } from "./config/remove-page.js";
import { DesignPage } from "./design/design-page.js";
import { FilePage } from "./files/file-page.js";
import { FilesDrawer, FilesPanel } from "./files/files-panel.js";
import { GroupAgent } from "./groups/group-agent.js";
import { GroupAsk } from "./groups/group-ask.js";
import { GroupFormPage } from "./groups/group-form.js";
import { GroupPage, GroupPlans, GroupPulls, GroupStories } from "./groups/group-page.js";
import { HarnessPage } from "./harness/harness-page.js";
import { HealthPage } from "./health/health-page.js";
import { InfrastructurePage } from "./infrastructure/infrastructure-page.js";
import { budgetPath } from "./insights/budget.js";
import { GroupInsights, InsightsPage } from "./insights/insights-view.js";
import { ADD_REPO, groupLink, NEW_GROUP } from "./links.js";
import { has, useGroups, useRepos } from "./lists.js";
import { AddRepoPage } from "./new/add-repo-page.js";
import { ProjectPage } from "./new/project-page.js";
import { TemplatePage } from "./new/template-page.js";
import { TemplatesPage } from "./new/templates-page.js";
import { PlansPage } from "./plans/plans-page.js";
import { PullsPage } from "./pulls/pulls-page.js";
import { LocalRunPage } from "./repo/local-run-page.js";
import { StoriesPage } from "./repo/stories-page.js";
import { StoryPage } from "./repo/story-page.js";
import { SettingsPage } from "./settings/settings-page.js";

const root = createRootRoute({
  component: function Root() {
    const path = useLocation({ select: ({ pathname }) => pathname });
    const { owner, name, _splat: file } = useParams({ strict: false });
    const branch = useBranch();
    const { data } = useRepos();
    const groups = useGroups().data;
    // Every repo belongs to a workspace, so nothing else comes before that.
    const isFirst = groups && (groups.workspaces.length === 0 || groups.free.length > 0);
    const repo = owner && name ? `${owner}/${name}` : undefined;
    const files =
      repo && has(data?.repos ?? [], repo) ? { repo, current: file, branch } : undefined;
    return (
      <Shell
        sidebar={<AppSidebar path={path} repo={repo} />}
        side={files && <FilesPanel key={repo} {...files} />}
        sideButton={files && <FilesDrawer key={repo} {...files} />}
      >
        {isFirst ? <GroupFormPage first /> : <Outlet />}
      </Shell>
    );
  },
  notFoundComponent: () => (
    <Page>
      <PageHeader title="There is nothing at this address" />
    </Page>
  ),
});

const repoRoute = createRoute({
  getParentRoute: () => root,
  path: "/w/$owner/$name",
  component: function Repo() {
    const repo = useRepo();
    const { data } = useRepos();
    if (!data || has(data.repos, repo)) return <Outlet />;
    return (
      <Page>
        <PageHeader title={repo} intro="This repo is not in your list.">
          <Button asChild variant="main">
            <a href={ADD_REPO}>Add a repo</a>
          </Button>
        </PageHeader>
      </Page>
    );
  },
});

/** Of the open file. The address is from outside, so it can have anything there. */
function useBranch(): string | undefined {
  const { branch }: { branch?: unknown } = useSearch({ strict: false });
  return typeof branch === "string" && branch ? branch : undefined;
}

function useRepo() {
  const { owner, name } = useParams({ from: "/w/$owner/$name" });
  return `${owner}/${name}`;
}

/** A screen of one repo. Another repo starts it from the beginning. */
const screen = <Path extends string>(
  path: Path,
  View: (props: { repo: string }) => React.ReactNode,
) =>
  createRoute({
    getParentRoute: () => repoRoute,
    path,
    component: function Screen() {
      const repo = useRepo();
      return <View key={repo} repo={repo} />;
    },
  });

type ConfigView = ComponentProps<typeof ConfigTabs>["view"];
const configScreen = (path: ConfigView, View: (props: { repo: string }) => React.ReactNode) =>
  screen(path, ({ repo }) => (
    <ConfigTabs repo={repo} view={path}>
      <View repo={repo} />
    </ConfigTabs>
  ));

/** A screen of a repo that has one thing in the address: a story, a plan or a file. */
const partScreen = <Path extends string>(
  path: Path,
  View: (props: { repo: string; part: string }) => React.ReactNode,
) =>
  createRoute({
    getParentRoute: () => repoRoute,
    path,
    component: function PartScreen() {
      const repo = useRepo();
      const { part, _splat } = useParams({ strict: false });
      return <View key={repo} repo={repo} part={part ?? _splat ?? ""} />;
    },
  });

/** A screen without a repo. Some have the number of a draft. */
const plainScreen = <Path extends string>(
  path: Path,
  View: (props: { plan: string | undefined }) => React.ReactNode,
) =>
  createRoute({
    getParentRoute: () => root,
    path,
    component: function PlainScreen() {
      const { plan } = useParams({ strict: false });
      return <View plan={plan} />;
    },
  });

/** The first thing in the list, or what a person does first. */
const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: function Home() {
    const repos = useRepos().data?.repos;
    const groups = useGroups().data?.workspaces;
    if (!repos || !groups) {
      return (
        <Page>
          <Loading shape="tiles">Reading your list</Loading>
        </Page>
      );
    }
    const [group] = groups;
    return <Navigate to={(group ? groupLink(group.name) : NEW_GROUP).slice(1)} replace />;
  },
});

/** A screen of a group. */
const groupScreen = <Path extends string>(
  path: Path,
  View: (props: { name: string }) => React.ReactNode,
) =>
  createRoute({
    getParentRoute: () => root,
    path,
    component: function GroupScreen() {
      const { group = "" } = useParams({ strict: false });
      return <View key={group} name={group} />;
    },
  });

const routeTree = root.addChildren([
  home,
  plainScreen("/new", AddRepoPage),
  plainScreen("/new/project", ProjectPage),
  plainScreen("/new/project/$plan", ProjectPage),
  plainScreen("/new/templates", TemplatesPage),
  plainScreen("/new/template", TemplatePage),
  plainScreen("/new/template/$plan", TemplatePage),
  plainScreen("/background", BackgroundPage),
  plainScreen("/groups/new", () => <GroupFormPage />),
  groupScreen("/g/$group", ({ name }) => (
    <GroupPage name={name} view="">
      <GroupStories name={name} />
    </GroupPage>
  )),
  groupScreen("/g/$group/backlog", ({ name }) => (
    <GroupPage name={name} view="backlog">
      <BacklogView
        path={`backlog?workspace=${encodeURIComponent(name)}`}
        budget={budgetPath({ group: name })}
        stories={groupLink(name)}
      />
    </GroupPage>
  )),
  groupScreen("/g/$group/plans", ({ name }) => (
    <GroupPage name={name} view="plans">
      {(repos) => <GroupPlans repos={repos} />}
    </GroupPage>
  )),
  groupScreen("/g/$group/pulls", ({ name }) => (
    <GroupPage name={name} view="pulls">
      {(repos) => <GroupPulls repos={repos} />}
    </GroupPage>
  )),
  groupScreen("/g/$group/insights", ({ name }) => (
    <GroupPage name={name} view="insights">
      {(repos) => <GroupInsights name={name} repos={repos} />}
    </GroupPage>
  )),
  groupScreen("/g/$group/ask", ({ name }) => (
    <GroupPage name={name} view="ask">
      <GroupAsk name={name} />
    </GroupPage>
  )),
  groupScreen("/g/$group/agent", ({ name }) => (
    <GroupPage name={name} view="agent">
      <GroupAgent name={name} />
    </GroupPage>
  )),
  groupScreen("/g/$group/edit", GroupFormPage),
  repoRoute.addChildren([
    screen("/", StoriesPage),
    partScreen("s/$part", ({ repo, part }) => (
      <StoryPage key={part} repo={repo} number={Number(part)} />
    )),
    partScreen("here/$part", ({ repo, part }) => (
      <LocalRunPage key={part} repo={repo} run={Number(part)} />
    )),
    screen("backlog", BacklogPage),
    screen("pulls", PullsPage),
    screen("design", DesignPage),
    screen("infrastructure", InfrastructurePage),
    screen("insights", InsightsPage),
    screen("plans", ({ repo }) => <PlansPage repo={repo} plan={undefined} />),
    partScreen("plans/$part", ({ repo, part }) => <PlansPage repo={repo} plan={part} />),
    partScreen("files/$", function File({ repo, part }) {
      const branch = useBranch();
      return <FilePage key={`${branch} ${part}`} repo={repo} path={part} branch={branch} />;
    }),
    configScreen("config", HealthPage),
    configScreen("config/agent", SettingsPage),
    configScreen("config/harness", HarnessPage),
    configScreen("config/keys", KeysPage),
    configScreen("config/local", LocalPage),
    configScreen("config/remove", RemovePage),
  ]),
]);

export const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
