import type { ReactNode } from "react";
import { Tabs } from "../components/parts.js";
import { repoLink } from "../links.js";

const TABS = [
  ["config", "Checklist"],
  ["config/agent", "Agent"],
  ["config/harness", "Harness"],
  ["config/keys", "Keys"],
  ["config/local", "Where it runs"],
  ["config/remove", "Remove"],
] as const;

type Props = { repo: string; view: (typeof TABS)[number][0]; children: ReactNode };

/** Everything that a person sets up in a repo, in one place. */
export const ConfigTabs = ({ repo, view, children }: Props) => (
  <>
    {/* The room above the tabs scrolls away. */}
    <nav aria-label="Configuration" className="sticky -top-6 z-2 bg-bg px-10 @max-md:px-5">
      <Tabs tabs={TABS} view={view} link={(path) => repoLink(repo, path)} />
    </nav>
    {children}
  </>
);
