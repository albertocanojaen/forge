import { useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { Kind } from "../../../../src/core/kind.js";
import type { Insights } from "../../../../src/github/insights.js";
import { useLoad } from "../api.js";
import { cn } from "../cn.js";
import { Button } from "../components/button.js";
import { Empty, Loading, Page, PageHeader, Problem, Section } from "../components/parts.js";
import { groupLink, repoLink } from "../links.js";
import { Figure } from "../repo/stories-view.js";
import { BudgetView, budgetPath } from "./budget.js";
import { ModelAdviceView } from "./model-advice.js";
import { OwnSessionsView } from "./own-sessions.js";

const PERIODS = [30, 90, 365];
const TOO_FEW = "Too few";

export const InsightsPage = ({ repo }: { repo: string }) => (
  <Page>
    <PageHeader title="Insights" intro="What was delivered, and what it cost." />
    <InsightsView
      path={`repos/${repo}/insights?`}
      link={repoLink}
      of={repo}
      setup={repo}
      own={repo}
    />
  </Page>
);

export const GroupInsights = ({ name, repos }: { name: string; repos: string[] }) => (
  <InsightsView
    path={`insights?workspace=${encodeURIComponent(name)}&`}
    link={groupLink}
    of={name}
    setup={repos[0] ?? ""}
  />
);

type Props = {
  path: string;
  link: (of: string, view: string) => string;
  /** The repo or the group. */
  of: string;
  /** The repo whose setup can be out of date. */
  setup: string;
  /** The repo to count the sessions of this person for. A group has none. */
  own?: string;
};

function InsightsView({ path, link, of, setup, own }: Props) {
  const { days: asked }: { days?: unknown } = useSearch({ strict: false });
  const days = PERIODS.find((one) => one === asked) ?? 30;
  const { data, error, reload } = useLoad<Insights>(`${path}days=${days}`);
  return (
    <>
      <BudgetView path={budgetPath(own ? { repo: own } : { group: of })} />
      <ModelAdviceView
        path={
          own ? `repos/${own}/model-advice` : `model-advice?workspace=${encodeURIComponent(of)}`
        }
      />
      <nav aria-label="Period" className="mt-6 flex flex-wrap gap-2">
        {PERIODS.map((one) => (
          <Button key={one} asChild>
            <a
              href={link(of, `insights?days=${one}`)}
              aria-current={one === days ? "true" : undefined}
              className="aria-[current]:border-ink aria-[current]:bg-selected"
            >
              {one === 365 ? "1 year" : `${one} days`}
            </a>
          </Button>
        ))}
      </nav>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Loading shape="tiles">Reading what became of the stories</Loading>}
      {data?.problems.map(({ repo, error }) => (
        <Problem key={repo} text={`${repo}: ${error}`} />
      ))}
      {data && <Numbers data={data} backlog={link(of, "backlog")} setup={setup} />}
      {own && <OwnSessionsView repo={own} days={days} />}
    </>
  );
}

function Numbers({ data, backlog, setup }: { data: Insights; backlog: string; setup: string }) {
  const { all, kinds, models, recorded, complete, problems } = data;
  if (all.stories === 0) {
    // Then the problem above is the reason.
    if (problems.length > 0) return null;
    return (
      <Empty text="No story was worked on in this time, so there is nothing to count.">
        <Button asChild variant="main">
          <a href={backlog}>Choose issues to start</a>
        </Button>
      </Empty>
    );
  }
  if (!recorded) {
    return (
      <Empty text="No run of these stories wrote down what it cost, because the runs are too old or use an old version of Forge.">
        <Button asChild variant="main">
          <a href={repoLink(setup, "config")}>Open the setup</a>
        </Button>
      </Empty>
    );
  }
  const { firstRound, costOfMerged } = all;
  const finished = `${all.finished} finished ${all.finished === 1 ? "story" : "stories"}`;
  return (
    <>
      <div className="mt-7 grid grid-cols-3 border-t border-b border-t-ink border-b-line @max-md:grid-cols-1 @max-md:*:border-l-0! @max-md:*:pl-0!">
        <Figure value={all.merged}>merged, of {finished}</Figure>
        <Figure value={costOfMerged?.text ?? (all.enough ? "None merged" : TOO_FEW)}>
          for one merged story, from {finished}
        </Figure>
        <Figure value={firstRound ? percent(firstRound) : TOO_FEW}>
          {firstRound
            ? `proven in the first round, of ${firstRound.of} stories`
            : `for the part proven in the first round, from ${finished}`}
        </Figure>
      </div>
      <p className="mt-3 max-w-[780px] text-quiet">
        All runs together cost {all.cost.text}. The cost of a merged story has the failed, dropped
        and open work in it.
        {!all.enough && " Forge shows rates from 5 finished stories on."}
        {!complete && " There was more on GitHub than Forge read, so these numbers are too low."}
      </p>
      <Groups title="By kind of work" first="Kind" groups={kinds} names={KINDS} />
      <Groups title="By model" first="Model" groups={models} names={MODELS} />
    </>
  );
}

const KINDS: Record<Kind, string> = {
  feature: "Feature",
  bug: "Bug",
  performance: "Performance",
  refactor: "Refactoring",
  tests: "Tests",
  docs: "Documentation",
  chore: "Maintenance",
  unknown: "No kind",
};
const MODELS: Record<string, string> = { unknown: "Not known", several: "Several models" };
const percent = ({ proven, of }: { proven: number; of: number }) =>
  `${Math.round((proven / of) * 100)}%`;

type GroupsProps = {
  title: string;
  first: string;
  groups: Insights["kinds"];
  names: Record<string, string>;
};

/** A table whose bars only repeat the number next to them. */
function Groups({ title, first, groups, names }: GroupsProps) {
  const most = Math.max(...groups.map(({ costOfMerged }) => costOfMerged?.usd ?? 0));
  return (
    <Section title={title}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard can only scroll what has the focus. */}
      <section className="overflow-x-auto" aria-label={title} tabIndex={0}>
        <table className="w-full min-w-[760px] table-fixed border-t border-ink text-left">
          <thead>
            <tr className="h-10 border-b border-line text-quiet">
              <Head className="w-[30%]">{first}</Head>
              <Head className="w-[11%]">Merged</Head>
              <Head className="w-[26%]">One merged story</Head>
              <Head>Proven in the first round</Head>
              <Head className="w-[10%]">Rounds</Head>
            </tr>
          </thead>
          <tbody>
            {groups.map(({ name, merged, finished, enough, costOfMerged, firstRound, rounds }) => (
              <tr key={name} className="h-11 border-b border-line">
                <th scope="row" className="py-2 pr-4 font-[650] wrap-anywhere">
                  {names[name] ?? name}
                </th>
                <Cell>
                  {merged} of {finished}
                </Cell>
                <Cell>
                  {costOfMerged ? (
                    <span className="grid grid-cols-[110px_1fr] items-center gap-3">
                      {costOfMerged.text}
                      <span
                        aria-hidden="true"
                        className="h-2 bg-ink"
                        style={{ width: `${most > 0 ? (costOfMerged.usd / most) * 100 : 0}%` }}
                      />
                    </span>
                  ) : (
                    <None>{enough ? "None merged" : TOO_FEW}</None>
                  )}
                </Cell>
                <Cell>
                  {firstRound ? (
                    `${percent(firstRound)} of ${firstRound.of}`
                  ) : (
                    <None>{TOO_FEW}</None>
                  )}
                </Cell>
                <Cell>{rounds === null ? <None>{TOO_FEW}</None> : rounds.toFixed(1)}</Cell>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </Section>
  );
}

const Head = ({ className, children }: { className?: string; children: ReactNode }) => (
  <th scope="col" className={cn("pr-4 font-normal", className)}>
    {children}
  </th>
);
const Cell = ({ children }: { children: ReactNode }) => (
  <td className="py-2 pr-4 tabular-nums">{children}</td>
);
const None = ({ children }: { children: ReactNode }) => (
  <span className="text-quiet">{children}</span>
);
