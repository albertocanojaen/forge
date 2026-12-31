import { Navigate } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import type { CriterionResult } from "../../../../src/core/criteria.js";
import type { Moved } from "../../../../src/core/follow-up.js";
import type { Story, StoryState } from "../../../../src/core/stories.js";
import { call, messageOf } from "../api.js";
import { Button } from "../components/button.js";
import { Icon, Spinner } from "../components/icon.js";
import {
  Code,
  LINK,
  Loading,
  Out,
  Page,
  PageHeader,
  Plain,
  Problem,
  Section,
  Text,
} from "../components/parts.js";
import { Signal } from "../components/sidebar.js";
import { notify } from "../components/toasts.js";
import { localRunLink, repoLink } from "../links.js";
import { DraftButton, MergeButton } from "../pulls/merge-button.js";
import { useMergeActions, useMerges } from "../pulls/merges.js";
import { Chat, type Draft } from "./chat.js";
import { useLocalRuns } from "./local-runs.js";
import { Idea, OpenCriteria } from "./open-criteria.js";
import { ChangedFiles, Workflow } from "./session.js";
import { isWorking, needsYou, useStories, wordOf } from "./state.js";
import { provenOf } from "./stories-view.js";

/** One story: what it had to do, what proves it, and what the person can do now. */
export function StoryPage({ repo, number }: { repo: string; number: number }) {
  const { data, error, reload } = useStories(repo, true);
  const story = data?.stories.find((one) => one.number === number);
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = { text, setText, field };
  const here = useLocalRuns(repo).data?.runs.find(({ issue }) => issue === number);
  // GitHub does not know a story that only ran on this computer.
  if (data && !story && here)
    return <Navigate to={localRunLink(repo, here.run).slice(1)} replace />;
  if (!story) {
    return (
      <Page>
        <PageHeader
          title={`Story #${number}`}
          {...(data && {
            intro: "It is not one of the newest stories of this repo. GitHub still has it.",
          })}
        >
          <Button asChild>
            <a href={repoLink(repo)}>See the stories</a>
          </Button>
        </PageHeader>
        {error && <Problem text={error} retry={reload} />}
        {!data && !error && <Loading>Reading the story</Loading>}
      </Page>
    );
  }
  const { title, state, pull, run, reason, proof, asks } = story;
  const working = isWorking(story);
  const [, runId] = /\/actions\/runs\/(\d+)/.exec(run?.url ?? "") ?? [];
  const steps = run && <Workflow repo={repo} run={run.url} active={working} />;
  return (
    <div className="flex flex-1 @max-lg:flex-col">
      <Page className="min-w-0 @max-lg:flex-none">
        <p className="mb-1.5 flex flex-wrap items-center gap-2">
          {needsYou(story) && <Signal />}
          {state === "running" && <Spinner size={16} />}
          <span className="font-semibold">{wordOf(story)}</span>
          <span className="text-quiet">
            Issue #{number}
            {pull && `, pull request #${pull.number}`}
          </span>
        </p>
        <PageHeader title={title} intro={introOf(story)} />
        {proof?.old && (
          <p className="mt-4 flex items-center gap-2">
            <Icon name="warning" size={16} />
            This proof is for an earlier commit. The pull request has a newer one, so look at its
            checks too.
          </p>
        )}
        {error && <Problem text={error} retry={reload} />}
        {here && (
          <p className="mt-4 text-quiet">
            This story also has{" "}
            <a href={localRunLink(repo, here.run)} className={LINK}>
              a run on this computer
            </a>
            .
          </p>
        )}
        {reason && (
          <Section title={asks ? "What the agent asks" : "Why it stopped"}>
            {asks && (
              <p className="mb-3">
                It wrote no code yet. Correct the criteria below, because the tests and the reviewer
                only look at them.
              </p>
            )}
            <Plain>{reason}</Plain>
          </Section>
        )}
        {proof?.openChecks && !working && (
          <Section title="Commands that did not go well">
            <p className="mb-3">
              The criteria are only about the tests. These commands of the project must go well too:
            </p>
            <ul className="grid gap-1.5">
              {proof.openChecks.map((command) => (
                <li key={command}>
                  <Code>{command}</Code>
                </li>
              ))}
            </ul>
            {runId && state === "check" && (
              <Correct path={`repos/${repo}/runs/${runId}/failure`} draft={draft} />
            )}
          </Section>
        )}
        {proof && proof.criteria.length > 0 && (
          <Criteria criteria={proof.criteria} moved={story.moved} repo={repo} />
        )}
        {!working && <OpenCriteria repo={repo} story={story} draft={draft} onDone={reload} />}
        {/* While it works, the steps are what a person came for. After that, the result is. */}
        {working && steps}
        {/* A run that ends can have changed them. */}
        {pull && <ChangedFiles key={state} repo={repo} pull={pull.number} />}
        {state !== "merged" && state !== "closed" && (
          <Chat repo={repo} story={story} draft={draft} onStart={reload} />
        )}
        {pull && !working && <Idea repo={repo} number={number} />}
        {!working && steps}
      </Page>
      <Decision repo={repo} story={story} draft={draft} onStop={reload} />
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

function introOf(story: Story): ReactNode {
  const { state, proof, reason } = story;
  if (proof) {
    const all = proof.criteria.length;
    if (all > 0 && provenOf(story) === all) {
      return `Every criterion has a test that proves it${proof.openChecks ? ", but something else failed" : ""}.`;
    }
    const other = story.moved?.length ? `, and ${story.moved.length} moved to another story` : "";
    return `${provenOf(story)} of ${all} criteria have a test that proves them${other}.`;
  }
  if (reason) return undefined;
  return <Text>{NOTHING[state] ?? "There is no proof on the pull request."}</Text>;
}

const RESULTS = {
  proven: { icon: "check", word: "Proven", color: "" },
  failed: { icon: "close", word: "Failed", color: "text-bad" },
  no_proof: { icon: "warning", word: "No proof", color: "" },
} as const;

const HEAD = "h-10 border-b border-ink pr-4 text-left text-[13px] font-normal text-quiet";
const CELL = "border-b border-line py-3 pr-4 text-left align-middle font-normal wrap-anywhere";

type CriteriaProps = { criteria: CriterionResult[]; moved?: Moved[] | undefined; repo?: string };

export const Criteria = ({ criteria, moved = [], repo }: CriteriaProps) => (
  <table aria-label="Criteria" className="mt-6 w-full border-separate border-spacing-0">
    <thead className="@max-md:hidden">
      <tr>
        <th className={`${HEAD} w-[46%]`}>Criterion</th>
        <th className={`${HEAD} w-[24%]`}>Test</th>
        <th className={`${HEAD} w-[14%]`}>Picture</th>
        <th className={`${HEAD} w-[16%] pr-0`}>Result</th>
      </tr>
    </thead>
    <tbody>
      {criteria.map(({ id, text, status, tests, screenshots }) => {
        const { icon, word, color } = RESULTS[status];
        const to = moved.find((one) => one.id === id)?.to;
        return (
          <tr
            key={id}
            className="h-16 @max-md:grid @max-md:h-auto @max-md:border-b @max-md:border-line @max-md:py-3 @max-md:*:border-0 @max-md:*:py-0.5"
          >
            <th scope="row" className={CELL}>
              <span className="font-semibold">{id}</span> {text}
            </th>
            <td className={CELL}>
              {tests.length > 0 ? (
                <ul className="type-code grid gap-1.5">
                  {tests.map((test) => (
                    <li key={test}>{test}</li>
                  ))}
                </ul>
              ) : (
                <span className="text-quiet">
                  {status === "no_proof" ? "No new test has this id" : "Named in the pull request"}
                </span>
              )}
            </td>
            <td className={`${CELL} type-code`}>{screenshots.join(", ")}</td>
            <td className={`${CELL} pr-0`}>
              {to ? (
                <Out href={`https://github.com/${repo}/issues/${to}`}>Moved to #{to}</Out>
              ) : (
                <span className={`flex items-center gap-2 ${color}`}>
                  <Icon name={icon} size={16} />
                  {word}
                </span>
              )}
            </td>
          </tr>
        );
      })}
    </tbody>
  </table>
);

type DecisionProps = { repo: string; story: Story; draft: Draft; onStop: () => void };

/** The column with what a person can do. */
function Decision({ repo, story, draft, onStop }: DecisionProps) {
  const { number, url, state, pull, run, proof } = story;
  const { data } = useMerges(repo, pull?.state === "OPEN");
  const actions = useMergeActions(repo);
  const { problem } = actions;
  const open = data?.pulls.find((one) => one.number === pull?.number);
  const method = open && "method" in open.route ? open.route.method : undefined;
  return (
    <aside
      aria-label="Decision"
      className="flex w-[340px] flex-none flex-col border-l border-line px-8 pt-8 pb-6 @max-lg:w-auto @max-lg:border-t @max-lg:border-l-0 @max-lg:px-10 @max-md:px-5"
    >
      {problem && <Problem text={problem} />}
      {open && (
        <div className="mb-2 grid *:justify-center empty:hidden">
          <MergeButton
            pull={open}
            actions={actions}
            variant={state === "review" ? "main" : "plain"}
            target={` into ${open.base}`}
          />
        </div>
      )}
      <div className="mb-6 grid gap-2 *:h-11 *:justify-center @max-lg:flex @max-lg:flex-wrap">
        {open && <DraftButton pull={open} actions={actions} />}
        {pull && (
          <Button asChild variant={state === "review" && !method ? "main" : "plain"}>
            <Out href={pull.url} className="no-underline">
              {state === "review" ? "Review pull request" : "Pull request"} #{pull.number}
              {open?.draft && ", draft"}
            </Out>
          </Button>
        )}
        {run && (
          <Button asChild>
            <Out href={run.url} className="no-underline">
              Open the run and its log
            </Out>
          </Button>
        )}
        <Button asChild>
          <Out href={url} className="no-underline">
            Issue #{number}
          </Out>
        </Button>
      </div>
      {open?.blocker && (
        <Fact title="Not ready to merge">
          {open.blocker}
          {open.checks === "failed" && !open.conflicts && (
            <Correct path={`repos/${repo}/pulls/${open.number}/failure`} draft={draft} />
          )}
        </Fact>
      )}
      {state === "running" && (
        <Fact title="Stop">
          <StopRun path={`repos/${repo}/stories/${number}/stop`} onStop={onStop} />
        </Fact>
      )}
      {proof && (
        <>
          <Fact title="Tests">{proof.tests}</Fact>
          <Fact title="Run">
            <dl className="grid grid-cols-[1fr_auto] gap-y-1">
              <dt>Time of the agent</dt>
              <dd>{proof.duration}</dd>
              <dt>Estimated cost</dt>
              <dd>{proof.cost}</dd>
              {proof.reviewCost && (
                <>
                  <dt>Cost of the review</dt>
                  <dd>{proof.reviewCost}</dd>
                </>
              )}
            </dl>
          </Fact>
        </>
      )}
      <p className="mt-auto pt-4 text-quiet">Forge never merges on its own.</p>
    </aside>
  );
}

export const Fact = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="border-t border-line py-4">
    <h2 className="mb-1.5 text-[15px] font-[650]">{title}</h2>
    <div className="text-quiet">{children}</div>
  </section>
);

/** Puts what the failed check said in the message. The person reads it, and sends it. */
function Correct({ path, draft: { text, setText, field } }: { path: string; draft: Draft }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function read() {
    setBusy(true);
    setProblem(undefined);
    try {
      const failure = (await call<{ text: string }>(path)).text;
      setText([text.trim(), failure].filter(Boolean).join("\n\n"));
      field.current?.scrollIntoView({ block: "center" });
      field.current?.focus({ preventScroll: true });
      notify("The error is in your message. Read it, and send it to the agent.");
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  }
  return (
    <div className="mt-3 text-ink">
      {problem && <Problem text={problem} />}
      <Button busy={busy} onClick={read}>
        {busy ? "Reading the log" : "Correct it with the agent"}
      </Button>
    </div>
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
      notify("GitHub is stopping the run.");
    } catch (error) {
      setProblem(messageOf(error));
      setStep("start");
    }
    onStop();
  }
  if (step === "done") return "It ends in a moment.";
  return (
    <>
      <p className="mb-3">Its work is lost, but it still costs what it used.</p>
      {problem && <Problem text={problem} />}
      <div className="flex gap-2 text-ink">
        {step === "start" ? (
          <Button onClick={() => setStep("ask")}>Stop this run</Button>
        ) : (
          <>
            <Button variant="main" busy={step === "busy"} onClick={stop}>
              {step === "busy" ? "Stopping" : "Stop it"}
            </Button>
            <Button disabled={step === "busy"} onClick={() => setStep("start")}>
              Keep it
            </Button>
          </>
        )}
      </div>
    </>
  );
}
