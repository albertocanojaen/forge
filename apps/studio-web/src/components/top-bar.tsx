import { IconButton } from "./button.js";

export type Tab = { id: string; title: string; href: string; note?: string | undefined };

type Props = {
  label: string;
  tabs: Tab[];
  current: string | undefined;
  /** What the button at the end makes, such as "New plan". */
  add: string;
  onAdd: () => void;
};

/** What is open. One is on the screen, and the others stay as they are. */
export const TopBar = ({ label, tabs, current, add, onAdd }: Props) => (
  <nav
    aria-label={label}
    className="sticky top-0 z-2 flex h-14 flex-none items-stretch overflow-x-auto border-b border-line bg-bg"
  >
    {tabs.map(({ id, title, href, note }) => (
      <a
        key={id}
        href={href}
        aria-current={id === current ? "page" : undefined}
        className="flex flex-col justify-center border-r border-line px-5 leading-[18px] whitespace-nowrap text-quiet hover:text-ink aria-[current=page]:font-[650] aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_0_-3px_0_var(--ink)]"
      >
        {title}
        {note && <span className="text-[13px] font-normal text-quiet">{note}</span>}
      </a>
    ))}
    <IconButton icon="plus" label={add} onClick={onAdd} className="h-full w-14 flex-none" />
  </nav>
);
