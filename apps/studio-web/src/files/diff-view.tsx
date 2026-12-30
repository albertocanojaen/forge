import { useMemo } from "react";
import { cn } from "../cn.js";
import { linesOf } from "./diff.js";

const LOOK = {
  added: { sign: "+", row: "bg-good-soft", mark: "text-good" },
  removed: { sign: "−", row: "bg-bad-soft", mark: "text-bad" },
  same: { sign: " ", row: "", mark: "" },
  place: { sign: "", row: "bg-soft text-quiet", mark: "" },
} as const;

/** More rows make the page slow, and nobody reads them here. */
const MOST = 3_000;

/** A change of one file, with green and red lines. It scrolls in its own frame. */
export function DiffView(props: { diff: string; name: string; rest?: string | undefined }) {
  const { diff, name, rest = "GitHub shows all of them." } = props;
  const lines = useMemo(() => linesOf(diff), [diff]);
  const numbered = lines.some(({ before, after }) => before !== undefined || after !== undefined);
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: so that the keyboard can scroll it.
      tabIndex={0}
      aria-label={`Changes in ${name}`}
      className="max-h-[480px] overflow-auto border border-line"
    >
      <div className="type-code min-w-max py-1">
        {lines.slice(0, MOST).map(({ kind, text, before, after }, i) => {
          const { sign, row, mark } = LOOK[kind];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same line can be there twice.
            <div key={i} data-kind={kind} className={cn("flex", row)}>
              {numbered && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex-none pr-2 text-right text-quiet select-none",
                    kind === "place" && "invisible",
                  )}
                >
                  <span className="inline-block w-11">{before}</span>
                  <span className="inline-block w-11">{after}</span>
                </span>
              )}
              {kind !== "place" && (
                <span className={cn("w-6 flex-none text-center font-semibold", mark)}>{sign}</span>
              )}
              <span className={cn("pr-4 whitespace-pre", kind === "place" && "pl-4")}>
                {text || " "}
              </span>
            </div>
          );
        })}
      </div>
      {lines.length > MOST && (
        <p className="border-t border-line px-4 py-3 text-quiet">
          These are the first {MOST} of {lines.length} lines. {rest}
        </p>
      )}
    </section>
  );
}
