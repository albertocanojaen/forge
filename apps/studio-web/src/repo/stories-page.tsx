import { Navigate } from "@tanstack/react-router";
import { Button } from "../components/button.js";
import { Empty, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { isSetUp, useChecks } from "../health/checks.js";
import { repoLink } from "../links.js";
import { LocalRuns, useLocalRuns } from "./local-runs.js";
import { useStories } from "./state.js";
import { StoriesView, titleOf } from "./stories-view.js";

export function StoriesPage({ repo }: { repo: string }) {
  const { data, error, reload } = useStories(repo, true);
  const checks = useChecks(repo);
  const here = useLocalRuns(repo).data?.runs ?? [];
  const isEmpty = data?.stories.length === 0 && here.length === 0;
  const stories = isEmpty && !checks.data && !checks.error ? undefined : data?.stories;
  // There is nothing to see here before Forge is set up, so the first screen says how.
  if (isEmpty && checks.data && !isSetUp(checks.data.checks)) {
    return <Navigate to={repoLink(repo, "config").slice(1)} replace />;
  }
  return (
    <Page>
      <PageHeader
        title={stories?.length ? titleOf(stories) : "Stories"}
        intro="An agent builds each story and brings proof for every criterion. You decide what is merged."
      >
        <Button asChild>
          <Out href={`https://github.com/${repo}`} className="no-underline">
            Open on GitHub
          </Out>
        </Button>
        <Button asChild variant={stories?.length === 0 ? "plain" : "main"}>
          <a href={repoLink(repo, "backlog")}>Start a story</a>
        </Button>
      </PageHeader>
      {error && <Problem text={error} retry={reload} />}
      {!stories && !error && <Loading shape="tiles">Reading the stories</Loading>}
      {isEmpty && stories && (
        <Empty
          text={
            <>
              No story has started here yet. Write an issue with acceptance criteria, start it from
              the backlog, and it shows up here with its proof. The first time, look at{" "}
              <a href={repoLink(repo, "config")} className="underline">
                what this repo needs
              </a>
              .
            </>
          }
        >
          <Button asChild variant="main">
            <Out href={`https://github.com/${repo}/issues/new/choose`} className="no-underline">
              Write an issue on GitHub
            </Out>
          </Button>
        </Empty>
      )}
      <LocalRuns repo={repo} />
      <StoriesView stories={stories?.map((story) => ({ ...story, repo })) ?? []} />
    </Page>
  );
}
