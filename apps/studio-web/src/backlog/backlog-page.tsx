import { Button } from "../components/button.js";
import { Out, Page, PageHeader } from "../components/parts.js";
import { budgetPath } from "../insights/budget.js";
import { repoLink } from "../links.js";
import { AutopilotView } from "./autopilot.js";
import { BacklogView } from "./backlog-view.js";

export const BacklogPage = ({ repo }: { repo: string }) => (
  <Page>
    <PageHeader title="Backlog" intro="Choose the issues that an agent works on next.">
      <Button asChild>
        <Out href={`https://github.com/${repo}/issues/new/choose`} className="no-underline">
          Write an issue on GitHub
        </Out>
      </Button>
    </PageHeader>
    <BacklogView
      path={`repos/${repo}/backlog`}
      budget={budgetPath({ repo })}
      stories={repoLink(repo)}
    />
    <AutopilotView repo={repo} />
  </Page>
);
