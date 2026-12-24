import type { RefineReview } from "../../../../src/github/refine.js";
import { planLink } from "../links.js";
import { PlanDesk } from "./plan-desk.js";
import { Replace, Review } from "./plan-review.js";
import { PlanStack } from "./plan-stack.js";

export const PlansPage = ({ repo, plan }: { repo: string; plan: string | undefined }) => (
  <PlanStack
    repo={repo}
    chosen={plan}
    link={(id) => planLink(repo, id)}
    suggest={(count) => `Sprint ${count}`}
    noun="plan"
  >
    {({ id, issue }) => {
      const path = issue ? `repos/${repo}/issues/${issue}/refine` : `repos/${repo}/plan`;
      return (
        <PlanDesk<RefineReview>
          place={`${repo}/${id}`}
          check={`${path}/check`}
          prompt={issue ? `${path}/prompt` : "plan-prompt"}
        >
          {({ replaces, ...review }, text) =>
            replaces ? (
              <Replace repo={repo} path={path} text={text} old={replaces} />
            ) : (
              <Review repo={repo} path={path} review={review} text={text} />
            )
          }
        </PlanDesk>
      );
    }}
  </PlanStack>
);
