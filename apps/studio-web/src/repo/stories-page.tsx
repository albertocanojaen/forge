import { Button } from "../components/button.js";
import { Empty, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { oldLink, repoLink } from "../links.js";
import { useStories } from "./state.js";
import { StoriesView, titleOf } from "./stories-view.js";

export function StoriesPage({ repo }: { repo: string }) {
  const { data, error, reload } = useStories(repo, true);
  const stories = data?.stories;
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
          <a href={oldLink(`${repo}/backlog`)}>Start a story</a>
        </Button>
      </PageHeader>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading>Reading the stories</Loading>}
      {stories?.length === 0 && (
        <Empty
          text={
            <>
              No story has started here yet. Write an issue with acceptance criteria, start it from
              the backlog, and it shows up here with its proof. The first time, look at{" "}
              <a href={repoLink(repo, "health")} className="underline">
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
      <StoriesView stories={stories?.map((story) => ({ ...story, repo })) ?? []} />
    </Page>
  );
}
