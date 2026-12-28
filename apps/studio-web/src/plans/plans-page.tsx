import { useState } from "react";
import type { RefineReview } from "../../../../src/github/refine.js";
import type { ListedPlan } from "../../../../src/server/app.js";
import { planLink } from "../links.js";
import { PlanDesk } from "./plan-desk.js";
import { Build, type Made, Replace, Spec, Stories } from "./plan-review.js";
import { PlanStack } from "./plan-stack.js";

export const PlansPage = ({ repo, plan }: { repo: string; plan: string | undefined }) => (
  <PlanStack
    repo={repo}
    chosen={plan}
    link={(id) => planLink(repo, id)}
    suggest={(count) => `Sprint ${count}`}
    noun="plan"
  >
    {(plan, stack) => <RepoPlan repo={repo} plan={plan} {...stack} />}
  </PlanStack>
);

type Props = { repo: string; plan: ListedPlan; next: () => void; busy: boolean };

function RepoPlan({ repo, plan: { id, issue, progress }, next, busy }: Props) {
  const path = issue ? `repos/${repo}/issues/${issue}/refine` : `repos/${repo}/plan`;
  /** GitHub can take a moment to list a new issue. */
  const [made, setMade] = useState<Made>([]);
  return (
    <PlanDesk<RefineReview>
      place={`${repo}/${id}`}
      check={`${path}/check`}
      prompt={issue ? `${path}/prompt` : "plan-prompt"}
      about={
        issue
          ? "Choose an agent of this computer. It reads the issue, asks what is not clear, and writes a better text or smaller stories with you. You read that before anything changes on GitHub."
          : "Choose an agent of this computer. It says where the project is, recommends a goal for the next sprint and asks what it needs to know. Then it writes the stories with you. You read them before Forge creates any issue on GitHub."
      }
      later={["Stories", "Build"]}
      sum={({ stories }) => count(stories.length)}
    >
      {({ review: { replaces, ...review }, text, go, again }) => {
        if (replaces) {
          const content = <Replace repo={repo} path={path} text={text} old={replaces} />;
          return [{ id: "replace", name: "Replace", note: `Issue #${replaces.number}`, content }];
        }
        const { spec } = review;
        const stories = review.stories.map((one) => ({
          ...one,
          issue: one.issue ?? made.find(({ key }) => key === one.key),
        }));
        const created = stories.filter(({ issue }) => issue).length;
        const merged = spec?.state === "merged";
        return [
          ...(spec
            ? [
                {
                  id: "spec",
                  name: "Spec",
                  done: merged,
                  needsYou: !merged && !!spec.pull,
                  note: merged ? "Merged" : spec.pull ? "Waits for you" : "New",
                  content: (
                    <Spec
                      {...{ path, text, spec }}
                      again={async () => {
                        const isMerged = (await again())?.spec?.state === "merged";
                        if (isMerged) go("stories");
                        return isMerged;
                      }}
                    />
                  ),
                },
              ]
            : []),
          {
            id: "stories",
            name: "Stories",
            done: created === stories.length,
            note: created > 0 ? `${created} of ${stories.length} created` : count(stories.length),
            content: (
              <Stories
                {...{ repo, path, text, review, stories }}
                onMade={(more) => setMade((old) => [...old, ...more])}
                onBuild={() => go("build")}
              />
            ),
          },
          {
            id: "build",
            name: "Build",
            done: !!progress && progress.all > 0 && progress.done === progress.all,
            note:
              progress && progress.all > 0 ? `${progress.done} of ${progress.all} done` : undefined,
            content: created > 0 && <Build {...{ repo, stories, progress, next, busy }} />,
          },
        ];
      }}
    </PlanDesk>
  );
}

const count = (stories: number) => (stories === 1 ? "1 story" : `${stories} stories`);
