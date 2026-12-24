import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useLocation,
  useParams,
} from "@tanstack/react-router";
import { AppSidebar } from "./app-sidebar.js";
import { Button } from "./components/button.js";
import { Page, PageHeader } from "./components/parts.js";
import { Shell } from "./components/shell.js";
import { HealthPage } from "./health/health-page.js";
import { oldLink } from "./links.js";
import { has, useRepos } from "./lists.js";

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

const routeTree = root.addChildren([repoRoute.addChildren([screen("health", HealthPage)])]);

export const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
