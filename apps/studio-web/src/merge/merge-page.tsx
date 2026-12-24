import { Button } from "../components/button.js";
import { Code, Done, Loading, Out, Page, PageHeader, Problem } from "../components/parts.js";
import { BUTTONS, useMergeActions, useMerges } from "./merges.js";

const KINDS = { work: "Change", release: "Release", hotfix: "Hotfix", sync: "Sync" } as const;
const commits = (count: number) => (count === 1 ? "1 commit" : `${count} commits`);

/** The open pull requests, each with the one right way to merge it. */
export function MergePage({ repo }: { repo: string }) {
  const { data, error, reload } = useMerges(repo);
  const { busy, done, problem, merge, release: openRelease } = useMergeActions(repo);
  if (!data) {
    return (
      <Page>
        <PageHeader title="Merge" />
        {error ? (
          <Problem text={error} retry={reload} />
        ) : (
          <Loading>Reading the pull requests</Loading>
        )}
      </Page>
    );
  }
  const { work, release } = data.branches;
  return (
    <Page>
      <PageHeader
        title="Merge"
        intro={
          release
            ? `Changes go to ${work} as one commit. A release goes from ${work} to ${release} with a merge commit, so that both keep the same history.`
            : `Every change goes to ${work} as one commit.`
        }
      />
      {done && <Done>{done}</Done>}
      {(problem ?? error) && <Problem text={problem ?? error ?? ""} />}
      {data.pulls.length === 0 && <p className="mt-7 border-t border-ink pt-5">Nothing is open.</p>}
      {data.pulls.length > 0 && (
        <ul className="mt-7 border-t border-ink">
          {data.pulls.map((pull) => {
            const { number, title, url, base, head, draft, route, blocker } = pull;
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
                  </p>
                  <p className="text-quiet">{blocker ?? ("why" in route ? route.why : "")}</p>
                </div>
                {"method" in route && (
                  <Button
                    disabled={blocker !== undefined || busy !== undefined}
                    onClick={() => merge(pull)}
                  >
                    {busy === number ? "Merging" : BUTTONS[route.method]}
                  </Button>
                )}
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
          <Button variant="main" disabled={busy !== undefined} onClick={openRelease}>
            {busy === 0 ? "Opening" : "Open the release"}
          </Button>
        </div>
      )}
    </Page>
  );
}
