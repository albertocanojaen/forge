import { useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useParams,
} from "@tanstack/react-router";
import { Shell } from "./components/shell.js";
import { PageHeader } from "./components/text.js";
import { TopBar } from "./components/top-bar.js";
import { HealthPage } from "./health/health-page.js";
import { tabsQuery } from "./queries.js";

const root = createRootRoute({
  component: Shell,
  notFoundComponent: () => <Message title="There is nothing at this address" />,
});

const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/w/$ws/health", params: { ws: "tea-shop" } });
  },
});

const health = createRoute({
  getParentRoute: () => root,
  path: "/w/$ws/health",
  component: HealthPage,
});

const session = createRoute({
  getParentRoute: () => root,
  path: "/w/$ws/s/$issue",
  component: function SessionPage() {
    const { ws, issue } = useParams({ from: "/w/$ws/s/$issue" });
    const { data: tabs = [] } = useQuery(tabsQuery(ws));
    return (
      <>
        <TopBar tabs={tabs} current={issue} />
        <Later />
      </>
    );
  },
});

// The screens that DESIGN.md builds after health.
const later = <Path extends string>(path: Path) =>
  createRoute({ getParentRoute: () => root, path, component: Later });

const routeTree = root.addChildren([
  home,
  health,
  session,
  later("/w/$ws/spec"),
  later("/w/$ws/sprint/$n"),
  later("/w/$ws/review/$pr"),
  later("/w/$ws/harness"),
  later("/w/$ws/harness/roles/$role"),
  later("/w/$ws/harness/mcp"),
  later("/new"),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function Later() {
  return <Message title="This screen is not built yet" />;
}

function Message({ title }: { title: string }) {
  return (
    <div className="px-10 py-8 max-md:px-5">
      <PageHeader title={title} />
    </div>
  );
}
