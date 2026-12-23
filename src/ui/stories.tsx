import type { Story, StoryState } from "../core/stories.js";
import { type Loaded, useLoad } from "./api.js";
import { Icon, Out, Problem, Skeleton, Text } from "./parts.js";

export type Stories = { stories: Story[] };

const STATES: Record<StoryState, string> = {
  waiting: "Waiting for a run",
  running: "Running",
  stopped: "Stopped",
  check: "Not all proven",
  review: "Ready to review",
  merged: "Merged",
  closed: "Closed",
};
const GROUPS: [string, StoryState[]][] = [
  ["Needs you", ["stopped", "check", "review"]],
  ["Working", ["running", "waiting"]],
  ["Done", ["merged", "closed"]],
];
export const needYou = (stories: Story[]) =>
  stories.filter(({ state }) => GROUPS[0]?.[1].includes(state)).length;

export const isWorking = (stories: Story[]) =>
  stories.some(({ state }) => state === "running" || state === "waiting");

/** Often while a run is going on, because then the answer changes. */
export const useStories = (repo: string) =>
  useLoad<Stories>(`repos/${repo}/stories`, (data) => (isWorking(data?.stories ?? []) ? 8 : 40));

export function StoryList({ repo, loaded }: { repo: string; loaded: Loaded<Stories> }) {
  const { data, error, reload } = loaded;
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {!data && !error && <Skeleton rows={4} />}
      {data?.stories.length === 0 && (
        <div className="empty">
          <h3>No stories yet</h3>
          <p>
            Write an issue with acceptance criteria and add the label <code>forge:ready</code>. It
            shows up here with its state and proof. The first time, look at{" "}
            <a href={`#${repo}/setup`}>what this repo needs</a>.
          </p>
          <Out href={`https://github.com/${repo}/issues/new/choose`}>Write an issue on GitHub</Out>
        </div>
      )}
      <StoryGroups stories={data?.stories ?? []} />
    </>
  );
}

/** A story with its repo, when the list has more than one. */
type Listed = Story & { repo?: string };

export function StoryGroups({ stories }: { stories: Listed[] }) {
  return GROUPS.map(([title, states]) => {
    const found = stories.filter(({ state }) => states.includes(state));
    if (found.length === 0) return null;
    return (
      <section key={title}>
        <h3>
          {title} <span className="count">{found.length}</span>
        </h3>
        <ul className="stories">
          {found.map((story) => (
            <StoryRow key={story.url} story={story} />
          ))}
        </ul>
      </section>
    );
  });
}

function StoryRow({ story }: { story: Listed }) {
  const { number, title, url, state, pull, run, proof, reason, repo } = story;
  const proven = proof?.criteria.filter(({ status }) => status === "proven").length;
  return (
    <li className="story">
      <details>
        <summary>
          <span className={`state ${state}`}>
            <Icon name={state} />
            {STATES[state]}
          </span>
          <span className="title">
            {title}
            {repo && <span className="repo">{repo}</span>}
          </span>
          <span className="number">{proof && `${proven} of ${proof.criteria.length} proven`}</span>
          <span className="number">{proof && costOf(proof.cost)}</span>
        </summary>
        <div className="more">
          {reason && <pre>{reason}</pre>}
          {proof && (
            <>
              <ul className="criteria">
                {proof.criteria.map(({ id, text, status, tests, screenshots }) => (
                  <li key={id}>
                    <Icon
                      name={
                        status === "proven" ? "review" : status === "failed" ? "stopped" : "check"
                      }
                    />
                    <div>
                      <p>
                        <strong>{id}</strong> {text}
                      </p>
                      <p className="quiet">
                        {status === "no_proof"
                          ? "No test has this id."
                          : `${status === "failed" ? "Failed" : "Proven"} by ${tests.join(", ") || "tests that are named in the pull request"}`}
                        {screenshots.length > 0 && ` · Screenshots: ${screenshots.join(", ")}`}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="quiet">
                Tests: {proof.tests}. Time of the agent: {proof.duration}. Estimated cost:{" "}
                {proof.cost}.
              </p>
            </>
          )}
          {!proof && !reason && (
            <p className="quiet">
              <Text>{NOTHING[state] ?? "There is no proof on the pull request."}</Text>
            </p>
          )}
          <p className="links">
            {pull && <Out href={pull.url}>Pull request #{pull.number}</Out>}
            {run && <Out href={run.url}>Run</Out>}
            <Out href={url}>Issue #{number}</Out>
          </p>
        </div>
      </details>
    </li>
  );
}

const NOTHING: Partial<Record<StoryState, string>> = {
  waiting:
    "No run is known for this issue. If this stays, remove the label `forge:ready` and add it again.",
  running: "The proof comes when the run ends.",
  stopped: "The run ended without a reason. Open the run to see its log.",
  closed: "This was closed without a proof.",
};

const costOf = (cost: string) =>
  cost === "unknown" ? "cost unknown" : cost.replace("less than ", "< ").replace("about ", "");
