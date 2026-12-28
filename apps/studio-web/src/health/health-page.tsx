import type { Check } from "../../../../src/github/checks.js";
import { Button } from "../components/button.js";
import { CopyButton, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { repoLink } from "../links.js";
import { useStories } from "../repo/state.js";
import { useChecks } from "./checks.js";
import { FixButton } from "./fix-button.js";
import { ago, headline } from "./headline.js";
import { type CheckLine, HealthView } from "./health-view.js";
import { SetupFiles } from "./setup-files.js";
import { SetupGuide } from "./setup-guide.js";

/** What a person must do comes first. */
const ORDER = ["missing", "unknown", "look", "ok"] as const;
const STATES = { missing: "failed", unknown: "unknown", look: "warning", ok: "passed" } as const;

export function HealthPage({ repo }: { repo: string }) {
  const { data, error, loading, at, reload } = useChecks(repo);
  const { data: found, error: unread } = useStories(repo, true);
  /** Nothing has run here yet. */
  const isNew = found?.stories.length === 0;
  const missing = data?.checks.some(({ state }) => state === "missing");
  if (!data || (missing && !found && !unread)) {
    return (
      <Page>
        <PageHeader title="Checklist" />
        {error ? (
          <Problem text={error} retry={reload} />
        ) : (
          <Loading shape="rows" count={8}>
            Looking at the repo
          </Loading>
        )}
        <SetupFiles repo={repo} />
      </Page>
    );
  }
  const { checks } = data;
  if (missing && isNew) return <SetupGuide {...{ repo, checks, loading, reload }} />;
  return (
    <HealthView
      {...headline(checks)}
      action={
        <>
          <Button variant={isNew ? "plain" : "main"} busy={loading} onClick={reload}>
            {loading ? "Checking" : "Check again"}
          </Button>
          {isNew && (
            <Button asChild variant="main">
              <a href={repoLink(repo, "backlog")}>Start your first story</a>
            </Button>
          )}
        </>
      }
      checks={ORDER.flatMap((state) => checks.filter((one) => one.state === state)).map((one) =>
        lineOf(repo, one),
      )}
      foot={`Last checked ${ago(at, new Date())}.`}
    >
      {error && <Problem text={error} />}
      <SetupFiles repo={repo} />
    </HealthView>
  );
}

function lineOf(repo: string, check: Check): CheckLine {
  const { area, name, state, help, command, url, page, fix } = check;
  if (state === "ok") return { id: name, area, state: "passed", message: name };
  return {
    id: name,
    area,
    state: STATES[state],
    message: name,
    fix: `${state === "unknown" ? "Your login may not look at this. " : ""}${help}${command ? ` \`${command}\`` : ""}`,
    actions: (
      <>
        {fix && state === "missing" && <FixButton repo={repo} fix={fix} />}
        {command && <CopyButton text={command}>Copy the command</CopyButton>}
        {page && (
          <Button asChild>
            <a href={repoLink(repo, page)}>Show the update</a>
          </Button>
        )}
        {url && (
          <Button asChild>
            <Out href={url} className="no-underline">
              Open on GitHub
            </Out>
          </Button>
        )}
      </>
    ),
  };
}
