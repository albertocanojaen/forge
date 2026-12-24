import type { ReactNode } from "react";
import { Icon } from "../components/icon.js";
import { Page, PageHeader, Text } from "../components/parts.js";

export type CheckLine = {
  id: string;
  /** One word. */
  area: string;
  state: "failed" | "warning" | "unknown" | "passed";
  message: string;
  /** How to repair it. Text between backticks is code. */
  fix?: string | undefined;
  actions?: ReactNode;
};

const STATES = {
  failed: { icon: "close", word: "Failed", color: "text-bad" },
  warning: { icon: "warning", word: "Warning", color: "" },
  unknown: { icon: "warning", word: "Cannot see", color: "" },
  passed: { icon: "check", word: "Passed", color: "" },
} as const;

type Props = {
  title: string;
  intro: string;
  action: ReactNode;
  checks: CheckLine[];
  foot: string;
  children?: ReactNode;
};

export const HealthView = ({ title, intro, action, checks, foot, children }: Props) => (
  <Page>
    <PageHeader title={title} intro={intro}>
      {action}
    </PageHeader>
    <ul className="mt-7 border-t border-ink">
      {checks.map((check) => (
        <CheckRow key={check.id} check={check} />
      ))}
    </ul>
    {children}
    <p className="mt-auto pt-4 text-quiet">
      <Text>{foot}</Text>
    </p>
  </Page>
);

function CheckRow({ check: { area, state, message, fix, actions } }: { check: CheckLine }) {
  const { icon, word, color } = STATES[state];
  return (
    <li
      className={`box-content grid grid-cols-[18px_120px_84px_1fr_auto] items-center gap-4 border-b border-line @max-lg:grid-cols-[18px_120px_84px_1fr] @max-lg:gap-y-0 @max-md:grid-cols-[18px_1fr_auto] @max-md:gap-y-2 @max-md:py-4 ${fix ? "min-h-19" : "min-h-13"}`}
    >
      <Icon name={icon} className={color} />
      <span className="font-[650]">{area}</span>
      <span className={color}>{word}</span>
      <div className="min-w-0 py-2.5 wrap-anywhere @max-md:col-span-2 @max-md:col-start-2 @max-md:py-0">
        <div>
          <Text>{message}</Text>
        </div>
        {fix && (
          <div className="text-quiet">
            <Text>{fix}</Text>
          </div>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap gap-2 @max-lg:col-start-4 @max-lg:pb-4 @max-md:pb-0 @max-md:col-span-2 @max-md:col-start-2">
          {actions}
        </div>
      )}
    </li>
  );
}
