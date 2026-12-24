import type { Check } from "../../../../src/github/checks.js";
import { useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { CopyButton, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { ago, headline } from "./headline.js";
import { type CheckLine, HealthView } from "./health-view.js";
import { SetupFiles } from "./setup-files.js";

/** What a person must do comes first. */
const ORDER = ["missing", "unknown", "ok"] as const;
const STATES = { missing: "failed", unknown: "unknown", ok: "passed" } as const;

export function HealthPage({ repo }: { repo: string }) {
  const { data, error, loading, at, reload } = useLoad<{ checks: Check[] }>(`repos/${repo}/checks`);
  if (!data) {
    return (
      <Page>
        <PageHeader title="Health" />
        {error ? <Problem text={error} retry={reload} /> : <Loading>Looking at the repo</Loading>}
        <SetupFiles repo={repo} />
      </Page>
    );
  }
  const { checks } = data;
  return (
    <HealthView
      {...headline(checks)}
      action={
        <Button variant="main" disabled={loading} onClick={reload}>
          {loading ? "Checking" : "Check again"}
        </Button>
      }
      checks={ORDER.flatMap((state) => checks.filter((one) => one.state === state)).map(lineOf)}
      foot={`Last checked ${ago(at, new Date())}.`}
    >
      {error && <Problem text={error} />}
      <SetupFiles repo={repo} />
    </HealthView>
  );
}

function lineOf({ area, name, state, help, command, url }: Check): CheckLine {
  if (state === "ok") return { id: name, area, state: "passed", message: name };
  return {
    id: name,
    area,
    state: STATES[state],
    message: name,
    fix: `${state === "unknown" ? "Your login may not look at this. " : ""}${help}${command ? ` \`${command}\`` : ""}`,
    actions: (
      <>
        {command && <CopyButton text={command}>Copy the command</CopyButton>}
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
