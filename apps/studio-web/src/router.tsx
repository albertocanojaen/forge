import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useLocation,
  useParams,
} from "@tanstack/react-router";
import { AppSidebar } from "./app-sidebar.js";
import { Button } from "./components/button.js";
import { Page, PageHeader } from "./components/parts.js";
import { Shell } from "./components/shell.js";
import { GroupFormPage } from "./groups/group-form.js";
import { GroupPage, GroupStories } from "./groups/group-page.js";
import { HealthPage } from "./health/health-page.js";
import { groupLink, oldLink, repoLink } from "./links.js";
import { has, useGroups, useRepos } from "./lists.js";
import { StoriesPage } from "./repo/stories-page.js";
import { StoryPage } from "./repo/story-page.js";

const root = createRootRoute({
  component: function Root() {
    const path = useLocation({ select: ({ pathname }) => pathname });
    const { owner, name } = useParams({ strict: false });
    const repo = owner && name ? `${owner}/${name}` : undefined;
    return (
      <Shell sidebar={<AppSidebar path={path} repo={repo} />}>
        <Outlet />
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
            <a href={oldLink("add")}>Add a repo</a>
          </Button>
        </PageHeader>
      </Page>
    );
  },
});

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

const story = createRoute({
  getParentRoute: () => repoRoute,
  path: "s/$number",
  component: function StoryScreen() {
    const { number } = useParams({ from: "/w/$owner/$name/s/$number" });
    const repo = useRepo();
    return <StoryPage key={`${repo} ${number}`} repo={repo} number={Number(number)} />;
  },
});

/** The first thing in the list, or what a person does first. */
const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: function Home() {
    const repos = useRepos().data?.repos;
    const groups = useGroups().data?.workspaces;
    if (!repos || !groups) return null;
    const [group] = groups;
    const [repo] = repos;
    if (group) return <Navigate to={groupLink(group.name).slice(1)} replace />;
    if (repo) return <Navigate to={repoLink(repo).slice(1)} replace />;
    location.replace(oldLink("add"));
    return null;
  },
});

const newGroup = createRoute({
  getParentRoute: () => root,
  path: "/groups/new",
  component: () => <GroupFormPage />,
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
  newGroup,
  groupScreen("/g/$group", ({ name }) => (
    <GroupPage name={name} view="">
      <GroupStories name={name} />
    </GroupPage>
  )),
  groupScreen("/g/$group/edit", GroupFormPage),
  repoRoute.addChildren([screen("/", StoriesPage), story, screen("health", HealthPage)]),
]);

export const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
