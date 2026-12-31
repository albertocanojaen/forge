import { useState } from "react";
import type {
  Backlog,
  BacklogIssue,
  RunLimit,
  StartResult,
} from "../../../../src/github/starter.js";
import type { RepoSetup } from "../../../../src/github/suggest.js";
import type { GroupBudget } from "../../../../src/server/app.js";
import { call, messageOf, useLoad } from "../api.js";
import { Button } from "../components/button.js";
import { Empty, Fold, LINK, Loading, Out, Plain, Problem, Section } from "../components/parts.js";
import { notify } from "../components/toasts.js";
import { BudgetWarning } from "../insights/budget.js";
import { repoLink } from "../links.js";
import { costOf } from "./cost.js";
import { type Place, PlaceChoice } from "./place-choice.js";
import { Refine } from "./refine.js";
import { type Pick, SetupChoice, startOf } from "./setup-choice.js";

type Choice = BacklogIssue & {
  repo: string;
  limit: RunLimit | undefined;
  repoSetup?: RepoSetup;
};

const keyOf = ({ repo, number }: { repo: string; number: number }) => `${repo}#${number}`;
const runs = (count: number) => (count === 1 ? "1 run" : `${count} runs`);

type Props = {
  /** A repo or a workspace of the server. */
  path: string;
  /** Where the server says what is left of the budget. */
  budget: string;
  /** The address of the stories that started. */
  stories: string;
};

/** The issues that no run has taken yet. */
export function BacklogView({ path, budget, stories }: Props) {
  const money = useLoad<GroupBudget>(budget);
  const { data, error, reload } = useLoad<Backlog>(path, () => 20);
  const [chosen, setPicked] = useState<Choice[]>([]);
  /** The setup of each story, by its key and the agent of its repo. */
  const [setups, setSetups] = useState<Record<string, Pick>>({});
  /** The stories that run on this computer, by their key. */
  const [places, setPlaces] = useState<Record<string, Place | undefined>>({});
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<StartResult[]>([]);
  const [problem, setProblem] = useState<string>();

  if (!data)
    return error ? (
      <Problem text={error} retry={reload} />
    ) : (
      <Loading>Reading the open issues</Loading>
    );
  const free = Math.max(0, data.parallel - data.working);
  const several = data.repos.length > 1;

  const pick = (choice: Choice, on: boolean) =>
    setPicked((old) => (on ? [...old, choice] : old.filter((one) => keyOf(one) !== keyOf(choice))));
  // The text stays the one that a person chose, but `forge.yml` can change after that.
  const picked = chosen.map((one) => {
    const { limit, setup, issues } = data.repos.find(({ repo }) => repo === one.repo) ?? {};
    if (!setup) return one;
    const { suggestions } = issues?.find(({ number }) => number === one.number) ?? one;
    return { ...one, limit, repoSetup: setup, suggestions };
  });
  // A model of one agent means nothing to another.
  const setupKey = (one: Choice) => `${keyOf(one)} ${one.repoSetup?.file.agent.runtime}`;
  const startFor = (one: Choice) => startOf(one, setups[setupKey(one)]);
  const costFor = (one: Choice): RunLimit | undefined => {
    const place = places[keyOf(one)];
    return place ? place.plan && { usd: place.plan.limit } : startFor(one).limit;
  };
  const cost = costOf(picked.map(costFor));
  /** Something is in the way of a run on this computer, or nobody saw yet what it does. */
  const isUnclear = picked.some((one) => places[keyOf(one)] && !places[keyOf(one)]?.plan);
  async function start() {
    setBusy(true);
    setProblem(undefined);
    try {
      // The text that was read, not the newest one. The server compares them.
      const wanted = picked.map((one) => {
        const { repo, number, digest } = one;
        const here = places[keyOf(one)]?.plan?.digest;
        if (here) return { repo, number, digest, here };
        const { kind, setup, trial } = startFor(one);
        return { repo, number, digest, kind, setup, trial };
      });
      const answer = await call<{ results: StartResult[] }>("start", "POST", { stories: wanted });
      setResults(answer.results);
      const started = answer.results.filter((one) => !one.error).length;
      if (started > 0) {
        notify(
          <>
            {runs(started)} started.{" "}
            <a href={stories} className={LINK}>
              See the stories
            </a>
          </>,
        );
      }
      setPicked([]);
      setSetups({});
      setPlaces({});
      setReading(false);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
      reload();
    }
  }

  if (reading) {
    return (
      <Section title="Read before you start">
        <p className="mb-4 text-quiet">
          An agent gets this text and works from it. Start only what you understand and trust.
        </p>
        <ul className="grid gap-6">
          {picked.map((one) => (
            <li key={keyOf(one)}>
              <p className="mb-2">
                <strong className="font-[650]">{one.title}</strong>{" "}
                <Out href={one.url}>
                  {several && one.repo}#{one.number}
                </Out>
              </p>
              <Plain>{one.text}</Plain>
              <PlaceChoice
                repo={one.repo}
                number={one.number}
                place={places[keyOf(one)]}
                onPlace={(change) =>
                  setPlaces((old) => ({ ...old, [keyOf(one)]: change(old[keyOf(one)]) }))
                }
              >
                <SetupChoice
                  repo={one.repo}
                  story={one}
                  name={keyOf(one)}
                  pick={setups[setupKey(one)]}
                  onPick={(pick) => setSetups({ ...setups, [setupKey(one)]: pick })}
                />
              </PlaceChoice>
            </li>
          ))}
        </ul>
        {problem && <Problem text={problem} />}
        {!isUnclear && (
          <p className="mt-6 mb-4">
            This can cost up to about <strong className="font-[650]">{cost}</strong> together. A run
            can go a little over its limit.
          </p>
        )}
        {money.error && <Problem text={money.error} retry={money.reload} />}
        <BudgetWarning budget={money.data?.budget} />
        <div className="mt-4 flex gap-2">
          <Button
            variant="main"
            // Not before it is known what is left.
            busy={busy}
            disabled={isUnclear || (!money.data && !money.error)}
            onClick={start}
          >
            {busy ? "Starting" : `Start ${runs(picked.length)}`}
          </Button>
          <Button disabled={busy} onClick={() => setReading(false)}>
            Back
          </Button>
        </div>
      </Section>
    );
  }
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {results.map(
        (one) =>
          one.error && (
            <Problem key={keyOf(one)} text={`${keyOf(one)} did not start. ${one.error}`} />
          ),
      )}
      <p className="mt-6 flex items-center gap-3">
        <span className="flex gap-[3px]" aria-hidden="true">
          {Array.from({ length: data.parallel }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the places have no other name.
            <i key={i} className={`h-1.5 w-6 ${i < data.working ? "bg-ink" : "bg-line"}`} />
          ))}
        </span>
        <span className="text-quiet">
          {data.working} of {runs(data.parallel)} going on.{" "}
          {free === 0 ? "Wait until one ends to start more." : `${free} more can start.`}
        </span>
      </p>
      {data.repos.map(({ repo, issues, limit, setup, error }) => {
        const ready = issues
          .filter(({ problem }) => !problem)
          // What can start comes first.
          .sort((a, b) => Number(a.waitsFor.length > 0) - Number(b.waitsFor.length > 0));
        const rest = issues.filter(({ problem }) => problem);
        const rows = (list: BacklogIssue[]) => (
          <ul className="border-t border-ink">
            {list.map((issue) => {
              const choice = { ...issue, repo, limit, ...(setup && { repoSetup: setup }) };
              const on = picked.some((one) => keyOf(one) === keyOf(choice));
              return (
                <li key={issue.number} className="flex items-start gap-3 border-b border-line">
                  <input
                    type="checkbox"
                    className="mt-3.5"
                    aria-label={`Choose ${issue.title}`}
                    checked={on}
                    // A chosen one can always be taken back.
                    disabled={
                      !on &&
                      (!!error ||
                        !!issue.problem ||
                        issue.waitsFor.length > 0 ||
                        picked.length >= free)
                    }
                    onChange={({ target }) => pick(choice, target.checked)}
                  />
                  <IssueRow repo={repo} issue={issue} />
                </li>
              );
            })}
          </ul>
        );
        return (
          <section key={repo} aria-label={repo} className="mt-6">
            {several && <h2 className="type-section mb-3">{repo}</h2>}
            {error && (
              <>
                <Problem text={error} />
                <a href={repoLink(repo, "config")} className={`${LINK} mb-6 inline-block`}>
                  See what this repo needs
                </a>
              </>
            )}
            {!error && issues.length === 0 && (
              <Empty text="No open issue waits here. An agent can plan the next stories with you, and Forge creates their issues when you agree. You can also write one on GitHub.">
                <Button asChild variant={several ? "plain" : "main"}>
                  <a href={repoLink(repo, "plans")}>Plan with an agent</a>
                </Button>
              </Empty>
            )}
            {ready.length > 0 && rows(ready)}
            {rest.length > 0 && (
              <Fold
                className="mt-4"
                open={ready.length === 0 && !error}
                title={
                  rest.length === 1 ? "1 issue is not ready" : `${rest.length} issues are not ready`
                }
              >
                {rows(rest)}
              </Fold>
            )}
          </section>
        );
      })}
      {picked.length > 0 && (
        <div className="sticky bottom-0 mt-auto flex items-center justify-between gap-4 border-t border-ink bg-bg py-4">
          <span>
            {picked.length} chosen, up to about {cost}
          </span>
          <Button variant="main" onClick={() => setReading(true)}>
            Read and start
          </Button>
        </div>
      )}
    </>
  );
}

/** GitHub leads from here to the pull request when the number is one. */
function blockerUrl(repo: string, link: string) {
  const [place, number] = link.split("#");
  return `https://github.com/${place || repo}/issues/${number}`;
}

function IssueRow({ repo, issue }: { repo: string; issue: BacklogIssue }) {
  const { number, title, url, criteria, problem, stopped, waitsFor } = issue;
  const count = criteria.length === 1 ? "1 criterion" : `${criteria.length} criteria`;
  const waits = waitsFor.length > 0;
  const state = problem
    ? "Not ready"
    : waits
      ? `Waits for ${waitsFor.length === 1 ? waitsFor[0] : `${waitsFor.length} others`}`
      : stopped
        ? "Stopped before"
        : count;
  return (
    <Fold
      className="min-w-0 flex-1"
      title={
        <>
          <span className="min-w-0 font-semibold wrap-anywhere">{title}</span>
          <span className={problem || waits || stopped ? "font-semibold" : "text-quiet"}>
            {state}
          </span>
        </>
      }
    >
      {problem && <Plain className="mb-3">{problem}</Plain>}
      {waits && (
        <p className="mb-3">
          Blocked by{" "}
          {waitsFor.map((link, i) => (
            <span key={link}>
              {i > 0 && ", "}
              <Out href={blockerUrl(repo, link)}>{link}</Out>
            </span>
          ))}
          . This can start when each one is closed or its pull request is merged.
        </p>
      )}
      <ul className="grid gap-1.5">
        {criteria.map(({ id, text }) => (
          <li key={id}>
            <span className="font-semibold">{id}</span> {text}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Refine repo={repo} number={number} />
        <Out href={url} className="ml-2">
          Issue #{number}
        </Out>
      </div>
    </Fold>
  );
}
