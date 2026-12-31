import type { ReactNode } from "react";
import type { Story, StoryState } from "../../../../src/core/stories.js";
import { Button } from "../components/button.js";
import { Spinner } from "../components/icon.js";
import { Section } from "../components/parts.js";
import { Signal } from "../components/sidebar.js";
import { storyLink } from "../links.js";
import { isWorking, needsYou, wordOf } from "./state.js";

export type Listed = Story & { repo: string };

const GROUPS: [title: string, states: StoryState[]][] = [
  ["Needs you", ["stopped", "check", "review"]],
  ["Working", ["running", "waiting"]],
  ["Done", ["merged", "closed"]],
];

export const provenOf = ({ proof }: Story) =>
  proof?.criteria.filter(({ status }) => status === "proven").length ?? 0;

export function titleOf(stories: Story[]): string {
  const waiting = stories.filter(needsYou).length;
  if (waiting > 0) return waiting === 1 ? "One story needs you" : `${waiting} stories need you`;
  return stories.some(isWorking) ? "The agents are working" : "Nothing needs you";
}

type Props = { stories: Listed[]; showRepo?: boolean };

/** The numbers, and then what a person must look at first. */
export function StoriesView({ stories, showRepo = false }: Props) {
  if (stories.length === 0) return null;
  const count = (check: (story: Story) => boolean) => stories.filter(check).length;
  const criteria = stories.reduce((sum, { proof }) => sum + (proof?.criteria.length ?? 0), 0);
  const proven = stories.reduce((sum, story) => sum + provenOf(story), 0);
  return (
    <>
      <div className="mt-7 grid grid-cols-4 border-t border-b border-t-ink border-b-line @max-md:grid-cols-2">
        <Figure value={`${count(({ state }) => state === "merged")} of ${stories.length}`}>
          stories merged
        </Figure>
        <Figure value={`${proven} of ${criteria}`}>criteria proven</Figure>
        <Figure value={count(({ state }) => state === "running")}>running now</Figure>
        <Figure value={count(needsYou)}>
          {count(needsYou) === 1 ? "waits for you" : "wait for you"}
        </Figure>
      </div>
      {GROUPS.map(([title, states]) => {
        const found = stories.filter(({ state }) => states.includes(state));
        return (
          found.length > 0 && (
            <Section key={title} title={title}>
              <ul className="border-t border-ink">
                {found.map((story) => (
                  <Row key={story.url} story={story} showRepo={showRepo} />
                ))}
              </ul>
            </Section>
          )
        );
      })}
    </>
  );
}

export const Figure = ({ value, children }: { value: ReactNode; children: ReactNode }) => (
  <div className="border-line py-3.5 pr-4 pl-5 not-first:border-l first:pl-0 @max-md:odd:border-l-0 @max-md:odd:pl-0">
    <div className="type-question tracking-normal">{value}</div>
    <span className="text-quiet">{children}</span>
  </div>
);

function Row({ story, showRepo }: { story: Listed; showRepo: boolean }) {
  const { number, title, state, proof, reason, repo } = story;
  const why = state === "stopped" ? reason?.split("\n", 1)[0] : undefined;
  return (
    <li className="grid min-h-19 grid-cols-[1fr_120px_96px_148px] items-center gap-6 border-b border-line @max-md:grid-cols-[1fr_auto] @max-md:gap-x-4 @max-md:gap-y-1 @max-md:py-4">
      <div className="min-w-0 py-2.5 @max-md:col-span-2 @max-md:py-0">
        <h3 className="text-[15px] leading-[22px] font-[650] wrap-anywhere">{title}</h3>
        <p className="flex items-center gap-1.5 text-quiet">
          {needsYou(story) && <Signal />}
          {state === "running" && <Spinner size={14} />}
          <span className="min-w-0 wrap-anywhere">
            {showRepo && `${repo}. `}
            {wordOf(story)}
            {why && `: ${why}`}
          </span>
        </p>
      </div>
      <span className="text-quiet">
        {proof && `${provenOf(story)} of ${proof.criteria.length} proven`}
      </span>
      <span className="text-right text-quiet">{proof && costOf(proof.cost)}</span>
      <div className="flex justify-end @max-md:col-span-2 @max-md:justify-start">
        <Button asChild>
          <a href={storyLink(repo, number)} aria-label={`Open ${title}`}>
            {proof ? "Open proof" : "Open"}
          </a>
        </Button>
      </div>
    </li>
  );
}

const costOf = (cost: string) =>
  cost === "unknown" ? "cost unknown" : cost.replace("less than ", "< ").replace("about ", "");
