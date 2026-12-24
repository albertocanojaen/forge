import type { ReactNode } from "react";
import { PageHeader } from "../components/parts.js";
import { ADD_REPO, NEW_PROJECT, TEMPLATES } from "../links.js";

const WAYS = [
  [ADD_REPO, "A repo you have", "Forge reads it first and overwrites nothing."],
  [NEW_PROJECT, "A new idea", "Make a plan with your agent, and get a repo with its first issues."],
  [TEMPLATES, "A template", "What new projects start from. Add your own."],
] as const;

/** The top of the screens that begin something. */
export const Start = ({ way, children }: { way: string; children?: ReactNode }) => (
  <>
    <PageHeader
      title="New workspace"
      intro="A workspace is one repo with its plans, its stories and its settings."
    />
    <div className="mt-7 grid max-w-[760px] grid-cols-3 gap-2 max-md:grid-cols-1">
      {WAYS.map(([href, title, text]) => (
        <a
          key={href}
          href={href}
          aria-current={href === way ? "page" : undefined}
          className="flex min-h-26 flex-col gap-1 border border-edge p-4 hover:border-ink hover:bg-soft aria-[current=page]:border-2 aria-[current=page]:border-ink aria-[current=page]:p-[15px]"
        >
          <strong className="text-[15px] font-[650]">{title}</strong>
          <span className="text-quiet">{text}</span>
        </a>
      ))}
    </div>
    {children}
  </>
);
