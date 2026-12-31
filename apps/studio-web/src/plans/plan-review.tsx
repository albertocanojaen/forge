import { useState } from "react";
import type { Runner } from "../../../../src/core/runner.js";
import type {
  PlanResult,
  PlanReview,
  Progress,
  ReviewedStory,
} from "../../../../src/github/plan.js";
import type { RefineReview } from "../../../../src/github/refine.js";
import type { Settings } from "../../../../src/github/setup.js";
import { call, messageOf, refresh, useLoad } from "../api.js";
import { cn } from "../cn.js";
import { Button } from "../components/button.js";
import { Select } from "../components/form.js";
import { Code, Done, Fold, LINK, Out, Plain, Problem } from "../components/parts.js";
import { DiffView } from "../files/diff-view.js";
import { repoLink, storyLink } from "../links.js";
import { useStories } from "../repo/state.js";
import { AGENTS } from "../settings/agent-fields.js";

export const issues = (count: number) => (count === 1 ? "1 issue" : `${count} issues`);

const SeeBacklog = ({ repo }: { repo: string }) => (
  <a href={repoLink(repo, "backlog")} className={LINK}>
    See the backlog
  </a>
);

type OldText = NonNullable<RefineReview["replaces"]>;
type ReplaceProps = { repo: string; path: string; text: string; old: OldText };

/** The issue is small enough, so its text gets better and no other issue is made. */
export function Replace({ repo, path, text, old }: ReplaceProps) {
  const { number, title, diff, digest } = old;
  // A run worked on it before, so its page has the messages, the code and the start of the next one.
  const isStory = useStories(repo, false).data?.stories.some((one) => one.number === number);
  const [state, setState] = useState<"open" | "busy" | "done">("open");
  const [problem, setProblem] = useState<string>();
  const replace = async () => {
    setState("busy");
    setProblem(undefined);
    try {
      await call(`${path}/replace`, "POST", { text, digest });
      setState("done");
    } catch (error) {
      setProblem(messageOf(error));
      setState("open");
    }
  };
  return (
    <>
      <p className="mb-3 text-quiet">
        #{number} {title}. Red lines go away, and green lines are new.
      </p>
      <DiffView diff={diff} name={`#${number}`} />
      {problem && <Problem text={problem} />}
      {state === "done" ? (
        <Done>
          #{number} has the new text.{" "}
          {isStory ? (
            <a href={storyLink(repo, number)} className={LINK}>
              Open the story to start a new run
            </a>
          ) : (
            <SeeBacklog repo={repo} />
          )}
        </Done>
      ) : (
        <Button variant="main" className="mt-4" busy={state === "busy"} onClick={replace}>
          {state === "busy" ? "Replacing" : `Replace the text of #${number}`}
        </Button>
      )}
    </>
  );
}

export type Made = PlanResult["created"];

type StoriesProps = {
  repo: string;
  path: string;
  text: string;
  review: PlanReview;
  /** The stories with the issues that were created since the check. */
  stories: ReviewedStory[];
  onMade: (made: Made) => void;
  onBuild: () => void;
};

/** Creates the issues that a person chose. */
export function Stories(props: StoriesProps) {
  const { repo, path, text, review, stories, onMade, onBuild } = props;
  const [keys, setKeys] = useState(stories.filter(({ issue }) => !issue).map(({ key }) => key));
  const [runners, setRunners] = useState<Record<string, Runner>>({});
  const [made, setMade] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { spec, brief, uncovered = [] } = review;
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { created, error } = await call<PlanResult>(`${path}/create`, "POST", {
        ...{ text, keys, runners },
      });
      onMade(created);
      setKeys((old) => (error ? old.filter((key) => !created.some((one) => one.key === key)) : []));
      setMade((old) => old + created.length);
      setProblem(error);
      // The first issue of a sprint makes its milestone, which says how far the sprint is.
      refresh(`plans/${repo}`);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = (key: string, on: boolean) =>
    setKeys((old) => (on ? [...old, key] : old.filter((other) => other !== key)));
  return (
    <>
      {brief && <p className="type-body mb-4 max-w-[780px] whitespace-pre-line">{brief}</p>}
      {stories.some(({ issue }) => !issue) && (
        <p className="mb-3 text-quiet">
          Choose who runs each story. You can still change it when you start one.
        </p>
      )}
      <ul className="border-t border-ink">
        {stories.map((story) => (
          <li key={story.key} className="flex items-start gap-3 border-b border-line py-1.5">
            <input
              type="checkbox"
              className="mt-3.5"
              aria-label={`Create ${story.title}`}
              checked={keys.includes(story.key)}
              disabled={busy || !!story.issue}
              onChange={({ target }) => choose(story.key, target.checked)}
            />
            <PlannedStory story={story} />
            {!story.issue && (
              <WhoRuns
                repo={repo}
                title={story.title}
                value={runners[story.key]}
                onChange={(runner) => {
                  const { [story.key]: _, ...others } = runners;
                  setRunners(runner ? { ...others, [story.key]: runner } : others);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {uncovered.length > 0 && (
        <p role="note" className="mt-4 border border-line px-4 py-3">
          No story yet for: {uncovered.join(", ")}
        </p>
      )}
      {problem && <Problem text={problem} />}
      {made > 0 && <Done>{issues(made)} created.</Done>}
      {spec && spec.state !== "merged" ? (
        <p className="mt-4 text-quiet">You can create them after the spec is merged.</p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {stories.some(({ issue }) => !issue) && (
            <Button variant="main" busy={busy} disabled={keys.length === 0} onClick={create}>
              {busy
                ? "Creating"
                : keys.length === 0
                  ? "Choose a story"
                  : `Create ${issues(keys.length)} in ${repo}`}
            </Button>
          )}
          {stories.some(({ issue }) => issue) && (
            <Button
              variant={stories.every(({ issue }) => issue) ? "main" : "plain"}
              onClick={onBuild}
            >
              Go on to build
            </Button>
          )}
        </div>
      )}
    </>
  );
}

type WhoProps = {
  repo: string;
  title: string;
  /** Nothing for the default agent. */
  value: Runner | undefined;
  onChange: (runner: Runner | undefined) => void;
};

/** A label on the issue says it, and the backlog selects it. A person can still change it there. */
function WhoRuns({ repo, title, value, onChange }: WhoProps) {
  const { data } = useLoad<Settings>(`repos/${repo}/settings`);
  const names: [Runner | "", string][] = [
    ["", "Default agent"],
    ["forgedev", "ForgeDev chooses"],
    ...(data?.values.other_agents ?? []).map(({ runtime }): [Runner, string] => [
      runtime,
      AGENTS[runtime].name,
    ]),
  ];
  return (
    <Select
      className="w-44 flex-none"
      aria-label={`Who runs ${title}`}
      value={value ?? ""}
      onChange={({ target }) =>
        onChange(names.find(([id]) => id === target.value)?.[0] || undefined)
      }
    >
      {names.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </Select>
  );
}

type SpecProps = {
  path: string;
  text: string;
  spec: NonNullable<PlanReview["spec"]>;
  /** Looks again if the person merged it, and goes on when that is so. */
  again: () => Promise<boolean>;
};

/** The goal goes in the repo first, and only a person can approve it. */
export function Spec({ path, text, spec, again }: SpecProps) {
  const [pull, setPull] = useState(spec.pull);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const open = async () =>
    setPull(await call<NonNullable<typeof pull>>(`${path}/spec`, "POST", { text }));
  const look = async () => {
    if (!(await again())) setProblem("GitHub says that it is not merged yet.");
  };
  const merged = spec.state === "merged";
  return (
    <>
      <Fold
        className="border-t border-b border-line border-t-ink"
        title={
          <>
            <Code>{spec.path}</Code>
            <span className={pull && !merged ? "font-semibold" : "text-quiet"}>
              {merged ? "Merged" : pull ? "Waits for you" : "New"}
            </span>
          </>
        }
      >
        <Plain>{spec.text}</Plain>
      </Fold>
      {problem && <Problem text={problem} />}
      {!merged &&
        (pull ? (
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <p role="status">
              Read and merge <Out href={pull.url}>pull request #{pull.number}</Out>.
            </p>
            <Button busy={busy} onClick={() => run(look)}>
              {busy ? "Checking" : "I merged it"}
            </Button>
          </div>
        ) : (
          <Button variant="main" className="mt-4" busy={busy} onClick={() => run(open)}>
            {busy ? "Opening" : "Open a pull request with the spec"}
          </Button>
        ))}
    </>
  );
}

type BuildProps = {
  repo: string;
  stories: ReviewedStory[];
  progress: Progress | undefined;
  /** Ends this plan and starts the one after it. */
  next: () => void;
  busy: boolean;
};

/** From the issues to the next plan. */
export function Build({ repo, stories, progress, next, busy }: BuildProps) {
  const finished = !!progress && progress.all > 0 && progress.done === progress.all;
  return (
    <>
      {progress && progress.all > 0 && (
        <p className="mb-5 flex items-center gap-3">
          <span className="flex flex-1 gap-[3px]" aria-hidden="true">
            {Array.from({ length: progress.all }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the places have no other name.
              <i key={i} className={cn("h-1.5 flex-1", i < progress.done ? "bg-ink" : "bg-line")} />
            ))}
          </span>
          <span className="flex-none text-quiet">
            {progress.done} of {progress.all} done
          </span>
        </p>
      )}
      <ul className="border-t border-ink">
        {stories.map(({ key, title, issue }) => (
          <li
            key={key}
            className="flex min-h-11 items-center justify-between gap-4 border-b border-line"
          >
            <span className="min-w-0 font-semibold wrap-anywhere">{title}</span>
            <span className="flex-none text-quiet">
              {issue ? <Out href={issue.url}>#{issue.number}</Out> : "No issue yet"}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        {!finished && (
          <Button asChild variant="main">
            <a href={repoLink(repo, "backlog")}>Choose what to start</a>
          </Button>
        )}
        <Button asChild>
          <a href={repoLink(repo)}>See the runs</a>
        </Button>
        <Button variant={finished ? "main" : "plain"} busy={busy} onClick={next}>
          {busy ? "Starting" : "Plan the next sprint"}
        </Button>
      </div>
    </>
  );
}

export const PlannedStory = ({ story }: { story: ReviewedStory }) => {
  const { title, text, needs, issue } = story;
  return (
    <Fold
      className="min-w-0 flex-1"
      title={
        <>
          <span className="font-semibold">{title}</span>
          <span className="text-quiet">
            {issue ? `Issue #${issue.number}` : needs.length > 0 && `After ${needs.join(", ")}`}
          </span>
        </>
      }
    >
      <Plain>{text}</Plain>
      {issue && (
        <p className="mt-3">
          <Out href={issue.url}>Open issue #{issue.number}</Out>
        </p>
      )}
    </Fold>
  );
};
