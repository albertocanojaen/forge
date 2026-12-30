import type { Budget } from "../../../../src/core/budget.js";
import type { GroupBudget } from "../../../../src/server/app.js";
import { useLoad } from "../api.js";
import { Icon } from "../components/icon.js";
import { Problem, Section } from "../components/parts.js";
import { Figure } from "../repo/stories-view.js";

/** Of a group, or of the group that a repo is in. */
export const budgetPath = ({ repo, group }: { repo?: string; group?: string }) =>
  repo ? `repos/${repo}/budget` : `budget?workspace=${encodeURIComponent(group ?? "")}`;

/** Shows nothing for a group without a budget. */
export function BudgetView({ path }: { path: string }) {
  const { data, error, reload } = useLoad<GroupBudget>(path, () => 60);
  if (error) return <Problem text={error} retry={reload} />;
  if (!data?.budget) return null;
  const { group, limit, spent, left, part } = data.budget;
  return (
    <Section title={`Budget of ${group} this month`}>
      <div className="grid grid-cols-3 border-t border-b border-t-ink border-b-line @max-md:grid-cols-1 @max-md:*:border-l-0! @max-md:*:pl-0!">
        <Figure value={spent}>spent by runs</Figure>
        <Figure value={left}>left</Figure>
        <Figure value={limit}>for the month</Figure>
      </div>
      <div className="mt-3 h-2 bg-line" aria-hidden="true">
        <div className="h-2 bg-ink" style={{ width: `${part * 100}%` }} />
      </div>
      <BudgetWarning budget={data.budget} />
    </Section>
  );
}

/** Only when most of it is spent. */
export function BudgetWarning({ budget }: { budget: Budget | undefined }) {
  if (!budget || budget.state === "fine") return null;
  const { group, spent, limit, left, state } = budget;
  return (
    <p role="status" className="mt-4 flex items-center gap-3 border border-ink px-4 py-3">
      <Icon name="warning" />
      <span className="min-w-0 wrap-anywhere">
        {state === "spent"
          ? `The budget of ${group} for this month is spent: ${spent} of ${limit}. No story starts by itself. You can still start one.`
          : `Most of the budget of ${group} for this month is spent: ${spent} of ${limit}, with ${left} left.`}
      </span>
    </p>
  );
}
