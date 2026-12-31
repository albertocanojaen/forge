import { type ReactNode, useState } from "react";
import type { LocalDetail, Published } from "../../../../src/local/desk.js";
import { call, messageOf, useLoad } from "../api.js";
import { Refine } from "../backlog/refine.js";
import { Button } from "../components/button.js";
import { Choice } from "../components/form.js";
import { Spinner } from "../components/icon.js";
import {
  Code,
  Loading,
  Out,
  Page,
  PageHeader,
  Plain,
  Problem,
  Section,
} from "../components/parts.js";
import { Signal } from "../components/sidebar.js";
import { notify } from "../components/toasts.js";
import { localPath } from "../config/local-page.js";
import { repoLink } from "../links.js";
import { lookOf } from "./local-runs.js";
import { FileList, StepList } from "./session.js";
import { Criteria, Fact } from "./story-page.js";

/** One run on this computer: how far it is, its patch and its proof, and what a person can do. */
export function LocalRunPage({ repo, run }: { repo: string; run: number }) {
  const path = `${localPath(repo)}/runs/${run}`;
  const { data, error, reload } = useLoad<LocalDetail>(path, (found) =>
    found && (found.state === "queued" || lookOf(found).isWorking) ? 3 : 15,
  );
  if (!data) {
    return (
      <Page>
        <PageHeader title={`Run ${run}`}>
          <Button asChild>
            <a href={repoLink(repo)}>See the stories</a>
          </Button>
        </PageHeader>
        {error ? <Problem text={error} retry={reload} /> : <Loading>Reading the run</Loading>}
      </Page>
    );
  }
  const { issue, title, reason, proof, patch, steps } = data;
  const { word, isWorking = data.state === "queued", needsYou } = lookOf(data);
  const list = (
    <Section title="Steps on this computer">
      <StepList name="Steps on this computer" steps={steps} folded={!isWorking} />
    </Section>
  );
  const rejected = proof?.verdicts.filter(({ isAccepted }) => !isAccepted) ?? [];
  return (
    <div className="flex flex-1 @max-lg:flex-col">
      <Page className="min-w-0 @max-lg:flex-none">
        <p role="status" className="mb-1.5 flex flex-wrap items-center gap-2">
          {needsYou && <Signal />}
          {lookOf(data).isWorking && <Spinner size={16} />}
          <span className="font-semibold">{word}</span>
          <span className="text-quiet">Issue #{issue}, on this computer</span>
        </p>
        <PageHeader title={title ?? `Story #${issue}`} intro={introOf(data)} />
        {error && <Problem text={error} retry={reload} />}
        {reason && (
          <Section title="What happened">
            <Plain>{reason}</Plain>
          </Section>
        )}
        {(data.state === "failed" || data.state === "cancelled") && (
          <Section title="Start it again">
            <p className="mb-3">
              Refine the story with your agent first, or start it as it is. In the backlog you
              choose again where it runs.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="main">
                <a href={repoLink(repo, "backlog")}>Start it from the backlog</a>
              </Button>
              <Refine repo={repo} number={issue} />
            </div>
          </Section>
        )}
        {isWorking && list}
        {proof && <Criteria criteria={proof.criteria} />}
        {proof && proof.missing.length > 0 && (
          <Section title="Not proven">
            <ul className="grid list-disc gap-1.5 pl-5 wrap-anywhere">
              {proof.missing.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          </Section>
        )}
        {rejected.length > 0 && (
          <Section title="What the second agent did not accept">
            <ul className="grid gap-1.5 wrap-anywhere">
              {rejected.map(({ id, reason }) => (
                <li key={id}>
                  <span className="font-semibold">{id}</span> {reason}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {patch && (
          <Section title="Changed files">
            <FileList
              files={patch.changed.files}
              noText={`There is no text to show here. "forge local show ${run}" names the file with the patch.`}
              rest={`"forge local show ${run}" names the file with all of them.`}
            />
          </Section>
        )}
        {!isWorking && list}
      </Page>
      <Decision repo={repo} path={path} detail={data} />
    </div>
  );
}

function introOf({ proof, state }: LocalDetail): string | undefined {
  if (!proof) return state === "queued" ? "It starts when the work before it ends." : undefined;
  const all = proof.criteria.length;
  const proven = proof.criteria.filter(({ status }) => status === "proven").length;
  return `The tests on this computer prove ${proven} of ${all} criteria. No CI ran on this patch here.`;
}

const short = (id: string) => <Code>{id.slice(0, 12)}</Code>;

function Decision({ repo, path, detail }: { repo: string; path: string; detail: LocalDetail }) {
  const { issue, attempt, round, cost, limit, can, patch, proof, baseSha, pull, ci } = detail;
  const isWorking = lookOf(detail).isWorking || detail.state === "queued";
  return (
    <aside
      aria-label="Decision"
      className="flex w-[340px] flex-none flex-col border-l border-line px-8 pt-8 pb-6 @max-lg:w-auto @max-lg:border-t @max-lg:border-l-0 @max-lg:px-10 @max-md:px-5"
    >
      {/* Another patch starts it from the beginning, so a yes is never for text that nobody read. */}
      {can.publish && patch && <Publish key={patch.sha256} path={path} patch={patch.sha256} />}
      {can.retry && (
        <Ask
          title="Try it again"
          text={`The first try may have cost up to $${limit}. Another one can cost up to $${limit} more.`}
          start="Start it again"
          yes={`Pay up to $${limit} more`}
          no="Not now"
          onYes={async () => {
            await call(`${path}/retry`, "POST", { confirmed: true });
            notify("The run waits for the service.");
          }}
        />
      )}
      {can.cancel && (
        <Ask
          title={isWorking ? "Stop" : "Leave it"}
          text={
            isWorking
              ? "Its work is lost, but it still costs what it used."
              : "Nothing goes to GitHub, and the story can start again."
          }
          start={isWorking ? "Stop this run" : "End this run"}
          yes={isWorking ? "Stop it" : "End it"}
          no="Keep it"
          onYes={async () => {
            await call(`${path}/cancel`, "POST");
            notify("The run ended.");
          }}
        />
      )}
      <div className="my-4 grid gap-2 *:h-11 *:justify-center @max-lg:flex @max-lg:flex-wrap">
        {pull && (
          <Button asChild>
            <Out href={`https://github.com/${repo}/pull/${pull}`} className="no-underline">
              Pull request #{pull}
            </Out>
          </Button>
        )}
        {ci && (
          <Button asChild>
            <Out href={ci} className="no-underline">
              Open the tests in CI
            </Out>
          </Button>
        )}
        <Button asChild>
          <Out href={`https://github.com/${repo}/issues/${issue}`} className="no-underline">
            Issue #{issue}
          </Out>
        </Button>
      </div>
      <Fact title="Evidence">
        <p className="mb-2">From this computer, not from CI. It is no proof for others.</p>
        <dl className="grid grid-cols-[1fr_auto] gap-y-1">
          <dt>Base commit</dt>
          <dd>{short(baseSha)}</dd>
          {patch && (
            <>
              <dt>Patch</dt>
              <dd>{short(patch.sha256)}</dd>
            </>
          )}
          {proof?.fingerprint && (
            <>
              <dt>Environment</dt>
              <dd>{short(proof.fingerprint)}</dd>
            </>
          )}
        </dl>
      </Fact>
      <Fact title="Run">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1">
          <dt>Attempt</dt>
          <dd>{attempt}</dd>
          <dt>Round</dt>
          <dd>{round} of 3</dd>
          <dt>Cost</dt>
          <dd>
            {cost} of ${limit}
          </dd>
        </dl>
      </Fact>
    </aside>
  );
}

const focus = (button: HTMLButtonElement | null) => button?.focus();

type AskProps = {
  title: string;
  text: string;
  start: string;
  yes: string;
  no: string;
  onYes: () => Promise<void>;
};

/** Asks once more. Then the button that changes nothing has the focus. */
function Ask({ title, text, start, yes, no, onYes }: AskProps) {
  const [step, setStep] = useState<"start" | "ask" | "busy">("start");
  const [problem, setProblem] = useState<string>();
  const act = async () => {
    setStep("busy");
    setProblem(undefined);
    try {
      await onYes();
    } catch (error) {
      setProblem(messageOf(error));
    }
    setStep("start");
  };
  return (
    <Fact title={title}>
      <p className="mb-3">{text}</p>
      {problem && <Problem text={problem} />}
      <Buttons>
        {step === "start" ? (
          <Button onClick={() => setStep("ask")}>{start}</Button>
        ) : (
          <>
            <Button variant="main" busy={step === "busy"} onClick={act}>
              {yes}
            </Button>
            <Button ref={focus} disabled={step === "busy"} onClick={() => setStep("start")}>
              {no}
            </Button>
          </>
        )}
      </Buttons>
    </Fact>
  );
}

const Buttons = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap gap-2 text-ink">{children}</div>
);

/** Sends exactly the patch on the screen. The server compares it with the files again. */
function Publish({ path, patch }: { path: string; patch: string }) {
  const [hasRead, setRead] = useState(false);
  /** The repo has no drafts, so a person has to agree to a normal pull request. */
  const [normal, setNormal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const publish = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const done = await call<Published>(`${path}/publish`, "POST", { patch, normal });
      if ("normal" in done) setNormal(true);
      else {
        notify(`Pull request #${done.pull} is there.`);
        if (done.problem) notify(done.problem, { bad: true });
      }
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  };
  return (
    <Fact title="Publish">
      <p className="mb-2">
        {normal
          ? "This repo has no draft pull requests, so nothing would hold back a merge."
          : "Forge opens a draft pull request with your login. Forge never merges on its own."}
      </p>
      <div className="mb-3 text-ink">
        <Choice
          type="checkbox"
          checked={hasRead}
          onChange={({ target }) => setRead(target.checked)}
        >
          <span>I read the patch {short(patch)}</span>
        </Choice>
      </div>
      {problem && <Problem text={problem} />}
      <Buttons>
        <Button variant="main" busy={busy} disabled={!hasRead} onClick={publish}>
          {busy
            ? "Publishing"
            : normal
              ? "Open a normal pull request"
              : "Open a draft pull request"}
        </Button>
      </Buttons>
    </Fact>
  );
}
