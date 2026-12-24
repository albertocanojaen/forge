import { Link } from "@tanstack/react-router";
import type { Tab } from "../studio.js";
import { IconButton } from "./button.js";

/** The open tabs of a session. Screens without tabs do not have this bar. */
export function TopBar({ tabs, current }: { tabs: Tab[]; current: string }) {
  return (
    <div className="flex h-14 flex-none items-stretch overflow-x-auto border-b border-line">
      {tabs.map((tab) =>
        tab.id === current ? (
          <div
            key={tab.id}
            className="flex items-center gap-2.5 whitespace-nowrap border-r border-line pr-2 pl-5 font-[650] shadow-[inset_0_-3px_0_var(--ink)]"
          >
            {tab.needsYou && <span className="size-2 bg-signal" />}
            {tab.title}
            <IconButton icon="close" size={14} label="Close tab" className="size-7" />
          </div>
        ) : (
          <Link
            key={tab.id}
            to={tab.to}
            className="flex items-center whitespace-nowrap border-r border-line px-5 text-quiet hover:text-ink"
          >
            {tab.title}
          </Link>
        ),
      )}
      <IconButton icon="plus" label="New tab" className="h-full w-14 flex-none" />
    </div>
  );
}
