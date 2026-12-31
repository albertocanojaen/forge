import { cn } from "../cn.js";

const PATHS = {
  busy: "M12 4a8 8 0 1 0 8 8",
  check: "M4 12.5l5 5L20 6.5",
  again: "M20 12a8 8 0 1 1-2.4-5.7M20 3v5h-5",
  close: "M5 5l14 14M19 5L5 19",
  down: "M5 9l7 7 7-7",
  files: "M3 5h7l2 3h9v11H3z",
  minus: "M6 12h12",
  menu: "M4 6h16M4 12h16M4 18h16",
  plus: "M12 5v14M5 12h14",
  right: "M9 5l7 7-7 7",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14M16 16l5 5",
  theme: "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16",
  warning: "M12 4v10M12 18v2",
} as const;

export type IconName = keyof typeof PATHS;

type Props = { name: IconName; size?: 14 | 16 | 18; className?: string };

/** Also for who wants less movement, but slowly: a still icon says that nothing works any more. */
export const TURNS = "animate-spin motion-reduce:animate-[spin_3s_linear_infinite]";

/** Something runs now. */
export const Spinner = ({ size = 18 }: { size?: 14 | 16 | 18 }) => (
  <Icon name="busy" size={size} className={TURNS} />
);

/** Always next to a word, or in a button with a label, so it is hidden from screen readers. */
export function Icon({ name, size = 18, className }: Props) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className={cn("flex-none", className)}
    >
      <path d={PATHS[name]} />
      {name === "theme" && <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />}
    </svg>
  );
}
