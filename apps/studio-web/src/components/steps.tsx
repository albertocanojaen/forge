import type { ReactNode } from "react";
import { cn } from "../cn.js";
import { Icon } from "./icon.js";

export type Step = {
  id: string;
  name: string;
  /** Some words on how far it is, such as "3 stories". */
  note?: string | undefined;
  done?: boolean | undefined;
  /** A person must do something here. */
  needsYou?: boolean | undefined;
  /** Without it, the step cannot be opened yet. */
  content?: ReactNode;
};

type Props = { steps: Step[]; current: string; onStep: (id: string) => void };

/**
 * One step on the screen at a time. The others keep their size and their state, because a terminal
 * runs in one of them and measures its room.
 */
export const Steps = ({ steps, current, onStep }: Props) => (
  <>
    <ol aria-label="Steps" className="mt-6 flex border-b border-line">
      {steps.map(({ id, name, note, done, needsYou, content }, i) => {
        const open = id === current;
        return (
          <li key={id} className={cn("min-w-0 flex-1", !open && "@max-md:flex-none")}>
            <button
              type="button"
              aria-label={name}
              aria-current={open ? "step" : undefined}
              disabled={!content}
              onClick={() => onStep(id)}
              className="flex h-16 w-full items-center gap-3 pr-4 text-left text-quiet enabled:hover:text-ink aria-[current=step]:text-ink aria-[current=step]:shadow-[inset_0_-3px_0_var(--ink)]"
            >
              <span
                className={cn(
                  "grid size-7 flex-none place-items-center border font-[650]",
                  open ? "border-ink bg-ink text-bg" : content ? "border-edge" : "border-line",
                )}
              >
                {done ? <Icon name="check" size={16} /> : i + 1}
              </span>
              <span className={cn("min-w-0 leading-[18px]", !open && "@max-md:hidden")}>
                <span className="block truncate font-[650]">{name}</span>
                {note && (
                  <span className="flex items-center gap-1.5 text-[13px] text-quiet">
                    {needsYou && <span className="size-2 flex-none bg-signal" />}
                    <span className="truncate">{note}</span>
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
    {steps.map(
      ({ id, name, content }) =>
        content && (
          <section
            key={id}
            aria-label={name}
            className={id === current ? "pt-6" : "invisible h-0 overflow-hidden"}
          >
            {content}
          </section>
        ),
    )}
  </>
);
