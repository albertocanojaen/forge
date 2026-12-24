import { useState } from "react";
import type { PlanResult, PlanReview, ReviewedStory } from "../../../../src/github/plan.js";
import type { RefineReview } from "../../../../src/github/refine.js";
import { call, messageOf } from "../api.js";
import { Button } from "../components/button.js";
import { Done, Fold, LINK, Out, Plain, Problem, Section } from "../components/parts.js";
import { repoLink } from "../links.js";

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
    <Section title="3. Replace the text of the issue">
      <p className="mb-3 text-quiet">
        #{number} {title}. Lines with "-" go away, and lines with "+" are new.
      </p>
      <Plain>{diff}</Plain>
      {problem && <Problem text={problem} />}
      {state === "done" ? (
        <Done>
          #{number} has the new text. <SeeBacklog repo={repo} />
        </Done>
      ) : (
        <Button variant="main" className="mt-4" disabled={state === "busy"} onClick={replace}>
          {state === "busy" ? "Replacing" : `Replace the text of #${number}`}
        </Button>
      )}
    </Section>
  );
}

type ReviewProps = { repo: string; path: string; review: PlanReview; text: string };

export function Review({ repo, path, review, text }: ReviewProps) {
  const [stories, setStories] = useState(review.stories);
  const [keys, setKeys] = useState(
    review.stories.filter(({ issue }) => !issue).map(({ key }) => key),
  );
  const [made, setMade] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const body = { text, keys };
      const result = await call<PlanResult>(`${path}/create`, "POST", body);
      const issueOf = (key: string) => result.created.find((one) => one.key === key);
      setStories((old) => old.map((one) => ({ ...one, issue: issueOf(one.key) ?? one.issue })));
      setKeys((old) => (result.error ? old.filter((key) => !issueOf(key)) : []));
      setMade((old) => old + result.created.length);
      setProblem(result.error);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = (key: string, on: boolean) =>
    setKeys((old) => (on ? [...old, key] : old.filter((other) => other !== key)));
  return (
    <Section title="3. Create the issues">
      {review.brief && <p className="type-body mb-2 whitespace-pre-line">{review.brief}</p>}
      <p className="mb-3 text-quiet">
        Read each story. An agent will work from this text, but only after you start it.
      </p>
      <ul className="border-t border-ink">
        {stories.map((story) => (
          <li key={story.key} className="flex items-start gap-3 border-b border-line">
            <input
              type="checkbox"
              className="mt-3.5"
              aria-label={`Create ${story.title}`}
              checked={keys.includes(story.key)}
              disabled={busy || !!story.issue}
              onChange={({ target }) => choose(story.key, target.checked)}
            />
            <PlannedStory story={story} />
          </li>
        ))}
      </ul>
      {problem && <Problem text={problem} />}
      {made > 0 && (
        <Done>
          {issues(made)} created. <SeeBacklog repo={repo} />
        </Done>
      )}
      {stories.some(({ issue }) => !issue) && (
        <Button
          variant="main"
          className="mt-4"
          disabled={busy || keys.length === 0}
          onClick={create}
        >
          {busy
            ? "Creating"
            : keys.length === 0
              ? "Choose a story"
              : `Create ${issues(keys.length)} in ${repo}`}
        </Button>
      )}
    </Section>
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
