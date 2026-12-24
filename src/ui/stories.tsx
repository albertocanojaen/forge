import { useState } from "react";
import type { Story, StoryState } from "../core/stories.js";
import { call, type Loaded, messageOf, useLoad } from "./api.js";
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
            Write an issue with acceptance criteria and start it from the{" "}
            <a href={`#${repo}/backlog`}>backlog</a>. It shows up here with its state and proof. The
            first time, look at <a href={`#${repo}/setup`}>what this repo needs</a>.
          </p>
          <Out href={`https://github.com/${repo}/issues/new/choose`}>Write an issue on GitHub</Out>
        </div>
      )}
      <StoryGroups
        stories={data?.stories.map((story) => ({ ...story, repo })) ?? []}
        onStop={reload}
      />
    </>
  );
}

type Listed = Story & { repo: string };
type Shown = { showRepo?: boolean; onStop: () => void };

export function StoryGroups({ stories, ...shown }: { stories: Listed[] } & Shown) {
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
            <StoryRow key={story.url} story={story} {...shown} />
          ))}
        </ul>
      </section>
    );
  });
}

function StoryRow({ story, showRepo, onStop }: { story: Listed } & Shown) {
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
            {showRepo && <span className="under">{repo}</span>}
            {state === "stopped" && reason && (
              <span className="under why">{reason.split("\n", 1)[0]}</span>
            )}
          </span>
          <span className="number">{proof && `${proven} of ${proof.criteria.length} proven`}</span>
          <span className="number">{proof && costOf(proof.cost)}</span>
          <Icon name="open" />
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
                {proof.cost}
                {proof.reviewCost && `, and ${proof.reviewCost} for the review`}.
              </p>
            </>
          )}
          {!proof && !reason && (
            <p className="quiet">
              <Text>{NOTHING[state] ?? "There is no proof on the pull request."}</Text>
            </p>
          )}
          <p className="links">
            {pull && (
              <Out href={pull.url} className={state === "review" ? "main" : undefined}>
                {state === "review" ? "Review pull request" : "Pull request"} #{pull.number}
              </Out>
            )}
            {run && <Out href={run.url}>Run</Out>}
            <Out href={url}>Issue #{number}</Out>
          </p>
          {state === "running" && (
            <StopRun path={`repos/${repo}/stories/${number}/stop`} onStop={onStop} />
          )}
        </div>
      </details>
    </li>
  );
}

/** Asks once more, because what the run did until now is lost. */
function StopRun({ path, onStop }: { path: string; onStop: () => void }) {
  const [step, setStep] = useState<"start" | "ask" | "busy" | "done">("start");
  const [problem, setProblem] = useState<string>();
  async function stop() {
    setStep("busy");
    setProblem(undefined);
    try {
      await call(path, "POST");
      setStep("done");
    } catch (error) {
      setProblem(messageOf(error));
      setStep("start");
    }
    onStop();
  }
  if (step === "done") return <p className="quiet">GitHub is stopping the run.</p>;
  return (
    <div className="links">
      {problem && <Problem text={problem} />}
      {step === "start" ? (
        <button type="button" onClick={() => setStep("ask")}>
          Stop this run
        </button>
      ) : (
        <>
          <span>Its work is lost, but it still costs what it used.</span>
          <button type="button" disabled={step === "busy"} onClick={stop}>
            {step === "busy" ? "Stopping…" : "Stop it"}
          </button>
          <button type="button" disabled={step === "busy"} onClick={() => setStep("start")}>
            Keep it
          </button>
        </>
      )}
    </div>
  );
}

const NOTHING: Partial<Record<StoryState, string>> = {
  waiting:
    "No run is known for this issue. If this stays, remove the label `forge:ready` on GitHub and start it again from the backlog.",
  running: "The proof comes when the run ends.",
  stopped: "The run ended without a reason. Open the run to see its log.",
  closed: "This was closed without a proof.",
};

const costOf = (cost: string) =>
  cost === "unknown" ? "cost unknown" : cost.replace("less than ", "< ").replace("about ", "");
