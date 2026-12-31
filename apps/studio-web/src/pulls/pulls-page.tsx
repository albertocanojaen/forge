import { Button } from "../components/button.js";
import { Icon, TURNS } from "../components/icon.js";
import { Code, Empty, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { ago } from "../health/headline.js";
import { repoLink } from "../links.js";
import { BlockerLink, DraftButton, MergeButton } from "./merge-button.js";
import { type Row, useMergeActions, useMerges } from "./merges.js";

const KINDS = { work: "Change", release: "Release", hotfix: "Hotfix", sync: "Sync" } as const;
/** The others are in the way, and that has its own text. */
const CHECKS: Partial<Record<Row["checks"], string>> = {
  passed: "Checks passed",
  none: "No checks",
};
const commits = (count: number) => (count === 1 ? "1 commit" : `${count} commits`);

export function PullsPage({ repo }: { repo: string }) {
  const { data, at, loading, reload } = useMerges(repo);
  const { work, release } = data?.branches ?? {};
  return (
    <Page>
      <PageHeader
        title="Pull requests"
        {...(work && {
          intro: release
            ? `Changes go to ${work} as one commit. A release goes from ${work} to ${release} with a merge commit, so that both keep the same history.`
            : `Every change goes to ${work} as one commit.`,
        })}
      >
        {data && (
          <>
            <span className="self-center text-quiet">Read {ago(at, new Date())}</span>
            <Button onClick={reload}>
              <Icon name="again" size={16} className={loading ? TURNS : ""} />
              Refresh
            </Button>
          </>
        )}
      </PageHeader>
      <RepoPulls repo={repo} />
    </Page>
  );
}

/** The open pull requests, each with the one right way to merge it. */
export function RepoPulls({ repo }: { repo: string }) {
  const { data, error, reload } = useMerges(repo);
  const actions = useMergeActions(repo);
  const { busy, problem, release: openRelease } = actions;
  if (!data) {
    if (error) return <Problem text={error} retry={reload} />;
    return <Loading>Reading the pull requests</Loading>;
  }
  const { work, release } = data.branches;
  return (
    <>
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {data.pulls.length === 0 && (
        <Empty text="No pull request is open. A story opens one here when its run ends.">
          <Button asChild variant={data.waiting > 0 ? "plain" : "main"}>
            <a href={repoLink(repo, "backlog")}>Choose issues to start</a>
          </Button>
        </Empty>
      )}
      {data.pulls.length > 0 && (
        <ul className="mt-7 border-t border-ink">
          {data.pulls.map((pull) => {
            const { number, title, url, base, head, draft, checks, route, blocker } = pull;
            return (
              <li
                key={number}
                className="flex min-h-19 items-center justify-between gap-6 border-b border-line py-3 @max-md:flex-col @max-md:items-start @max-md:gap-3"
              >
                <div className="min-w-0 wrap-anywhere">
                  <p>
                    <Out href={url} className="text-[15px] font-[650] no-underline hover:underline">
                      {title}
                    </Out>{" "}
                    <span className="text-quiet">#{number}</span>
                  </p>
                  <p className="text-quiet">
                    {"kind" in route && `${KINDS[route.kind]}: `}
                    <Code>{head}</Code> into <Code>{base}</Code>
                    {draft && ", draft"}
                    {!blocker && `. ${CHECKS[checks]}`}
                  </p>
                  <p className="text-quiet">{blocker ?? ("why" in route ? route.why : "")}</p>
                </div>
                <div className="flex flex-none flex-wrap items-start justify-end gap-2 @max-md:flex-initial @max-md:justify-start">
                  <DraftButton pull={pull} actions={actions} />
                  <MergeButton pull={pull} actions={actions} />
                  <BlockerLink pull={pull} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data.waiting > 0 && (
        <div className="mt-8 flex items-center justify-between gap-6 border border-line px-5 py-[18px] @max-md:flex-col @max-md:items-start">
          <p>
            {release} does not have {commits(data.waiting)} of {work}. Look at staging before you
            release.
          </p>
          <Button
            variant="main"
            busy={busy === 0}
            disabled={busy !== undefined}
            onClick={openRelease}
          >
            {busy === 0 ? "Opening" : "Open the release"}
          </Button>
        </div>
      )}
    </>
  );
}
