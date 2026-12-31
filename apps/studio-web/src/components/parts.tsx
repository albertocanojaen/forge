import { type ComponentProps, type KeyboardEvent, type ReactNode, useState } from "react";
import { cn } from "../cn.js";
import { Button } from "./button.js";
import { Icon, Spinner } from "./icon.js";

/** Shows the parts between backticks as code: "`github` has no token". */
export function Text({ children }: { children: string }) {
  return children.split("`").map((part, i) =>
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts have no other name.
      <code key={i} className="type-code">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

export const Code = ({ children }: { children: ReactNode }) => (
  <code className="type-code wrap-anywhere">{children}</code>
);

/** The room of a screen. */
export const Page = ({ className, ...rest }: ComponentProps<"div">) => (
  <div className={cn("flex flex-1 flex-col px-10 py-8 @max-md:px-5", className)} {...rest} />
);

type PageHeaderProps = { title: ReactNode; intro?: ReactNode; children?: ReactNode };

/** The title of a screen, with its buttons as children. */
export function PageHeader({ title, intro, children }: PageHeaderProps) {
  return (
    <div className="flex items-start justify-between gap-8 @max-md:flex-col @max-md:gap-4">
      <div className="min-w-0">
        <h1 className="type-title wrap-anywhere">{title}</h1>
        {intro && <p className="type-body mt-1.5 max-w-[780px] text-quiet">{intro}</p>}
      </div>
      {children && (
        <div className="flex flex-none flex-wrap gap-2 pt-0.5 @max-md:flex-initial">{children}</div>
      )}
    </div>
  );
}

type SectionProps = { title: string; aside?: ReactNode; className?: string; children: ReactNode };

export const Section = ({ title, aside, className, children }: SectionProps) => (
  <section className={cn("mt-8", className)}>
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <h2 className="type-section">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div
      role="alert"
      className="my-4 flex items-center gap-3 border border-bad px-4 py-3 @max-md:flex-wrap"
    >
      <Icon name="close" className="text-bad" />
      <p className="min-w-0 flex-1 whitespace-pre-line wrap-anywhere">
        <Text>{text}</Text>
      </p>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

type Shape = "rows" | "tiles" | "text" | "code" | "form";
type LoadingProps = {
  /** For who cannot see it, for example "Reading the stories". */
  children: string;
  /** What comes: "tiles" has rows below them. */
  shape?: Shape;
  /** How many rows, lines or fields. */
  count?: number;
  className?: string;
};

const WIDTHS = ["w-3/5", "w-2/5", "w-1/2", "w-1/3", "w-3/4"];
const Bar = ({ className }: { className?: string | undefined }) => (
  <span className={cn("block h-3 bg-line", className)} />
);

/** Gray lines in the shape of what comes, so that nothing jumps when it is there. */
export const Loading = ({ children, shape = "rows", count = 4, className }: LoadingProps) => {
  const all = Array.from({ length: count }, (_, i) => WIDTHS[i % WIDTHS.length]);
  const rows = (
    <div className="border-t border-line">
      {all.map((width, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no other name.
          key={i}
          className="flex h-14 items-center justify-between gap-6 border-b border-line"
        >
          <Bar className={width} />
          <Bar className="w-16" />
        </div>
      ))}
    </div>
  );
  // biome-ignore lint/suspicious/noArrayIndexKey: the lines have no other name.
  const lines = all.map((width, i) => <Bar key={i} className={width} />);
  return (
    <div role="status" className={cn("my-6 animate-[wait_1ms_200ms_backwards]", className)}>
      <span className="sr-only">{children}</span>
      <div aria-hidden="true" className="motion-safe:animate-pulse">
        {shape === "rows" && rows}
        {shape === "tiles" && (
          <>
            <div className="mb-8 grid grid-cols-3 border-t border-b border-line">
              {[1, 2, 3].map((one) => (
                <div key={one} className="grid gap-3 py-5 pr-4">
                  <Bar className="h-5 w-16" />
                  <Bar className="w-28 max-w-full" />
                </div>
              ))}
            </div>
            {rows}
          </>
        )}
        {shape === "text" && <div className="grid gap-3">{lines}</div>}
        {shape === "code" && <div className="grid gap-3 border border-line px-4 py-4">{lines}</div>}
        {shape === "form" && (
          <div className="grid max-w-[372px] gap-8">
            {all.map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the fields have no other name.
              <div key={i} className="grid gap-2">
                <Bar className="w-24" />
                <span className="block h-11 border border-line" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/** What runs now, for work with steps that a person waits for. */
export const Working = ({ children }: { children: string }) => (
  <p role="status" className="my-4 flex items-center gap-3">
    <Spinner />
    {children}
  </p>
);

/** Something worked. */
export const Done = ({ children }: { children: ReactNode }) => (
  <p role="status" className="my-4 flex items-center gap-3 border border-line px-4 py-3">
    <Icon name="check" />
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </p>
);

/** One sentence, and what ends the emptiness. */
export const Empty = ({ text, children }: { text: ReactNode; children?: ReactNode }) => (
  <div className="mt-7 flex flex-col items-start gap-4 border-t border-ink pt-5">
    <p className="type-body max-w-[780px]">{text}</p>
    {children}
  </div>
);

export const LINK = "underline underline-offset-3";

/** Only pages of GitHub, whatever the answer says. */
export function Out({ href, className, ...rest }: ComponentProps<"a"> & { href: string }) {
  if (!href.startsWith("https://github.com/")) return rest.children;
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn(LINK, className)} {...rest} />
  );
}

export function CopyButton({ text, children = "Copy" }: { text: string; children?: string }) {
  const [word, setWord] = useState(children);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setWord("Copied"),
      () => setWord("Select it to copy"),
    );
  return (
    <Button onClick={copy} aria-live="polite">
      {word}
    </Button>
  );
}

/** A command for a terminal. */
export const Command = ({ children }: { children: string }) => (
  <div className="flex items-center justify-between gap-4 bg-soft py-2 pr-2 pl-4">
    <span className="min-w-0 wrap-anywhere">
      <Code>{children}</Code>
    </span>
    <CopyButton text={children} />
  </div>
);

/** A longer text, exactly as it is. It scrolls in its own frame. */
export const Plain = ({ className, ...rest }: ComponentProps<"pre">) => (
  <pre
    className={cn(
      "type-code max-h-[480px] overflow-auto bg-soft px-4 py-3 whitespace-pre-wrap",
      className,
    )}
    {...rest}
  />
);

type FoldProps = Omit<ComponentProps<"details">, "title"> & { title: ReactNode };

export const Fold = ({ title, className, children, ...rest }: FoldProps) => (
  <details className={cn("group/fold", className)} {...rest}>
    <summary className="flex min-h-11 list-none items-center gap-2 hover:underline">
      <Icon name="right" size={16} className="group-open/fold:rotate-90" />
      <span className="flex min-w-0 flex-1 items-center justify-between gap-4">{title}</span>
    </summary>
    <div className="pb-4 pl-6">{children}</div>
  </details>
);

/** A fold with something large in it, such as a file. It is made when a person opens it. */
export function LateFold({
  children,
  ...rest
}: Omit<FoldProps, "children"> & { children: () => ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <Fold {...rest} onToggle={(event) => event.currentTarget.open && setOpened(true)}>
      {opened && children()}
    </Fold>
  );
}

const TABS = "flex gap-7 overflow-x-auto border-b border-line bg-bg";
const TAB = "flex h-11 flex-none items-center gap-1.5 text-quiet hover:text-ink";
type Tab = readonly [view: string, name: string];
type TabsProps = { tabs: readonly Tab[]; view: string; link: (view: string) => string };

export const Tabs = ({ tabs, view, link }: TabsProps) => (
  <div className={cn("sticky top-0 z-2 mt-6", TABS)}>
    {tabs.map(([path, name]) => (
      <a
        key={path}
        href={link(path)}
        aria-current={path === view ? "page" : undefined}
        className={cn(
          TAB,
          "aria-[current=page]:font-[650] aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_0_-3px_0_var(--ink)]",
        )}
      >
        {name}
      </a>
    ))}
  </div>
);

type Part<Id extends string> = {
  id: Id;
  name: string;
  /** A word about its state, next to the name. */
  note?: ReactNode;
};
type PartTabsProps<Id extends string> = {
  label: string;
  parts: readonly Part<Id>[];
  shown: Id;
  onShow: (id: Id) => void;
};

/** Tabs for the parts of one screen or form, which have no address of their own. */
export function PartTabs<Id extends string>({ label, parts, shown, onShow }: PartTabsProps<Id>) {
  const move = (event: KeyboardEvent) => {
    const now = parts.findIndex(({ id }) => id === shown);
    const last = parts.length - 1;
    const steps: Record<string, number> = {
      ...{ ArrowRight: now === last ? 0 : now + 1, ArrowLeft: now === 0 ? last : now - 1 },
      ...{ Home: 0, End: last },
    };
    const next = parts[steps[event.key] ?? -1];
    if (!next) return;
    event.preventDefault();
    onShow(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={TABS} onKeyDown={move}>
      {parts.map(({ id, name, note }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`tab-${id}`}
          aria-controls={`part-${id}`}
          aria-selected={id === shown}
          // Only one of them is a stop of the Tab key, and the arrows go to the others.
          tabIndex={id === shown ? 0 : -1}
          onClick={() => onShow(id)}
          className={cn(
            TAB,
            "-outline-offset-2 aria-selected:text-ink aria-selected:shadow-[inset_0_-3px_0_var(--ink)]",
          )}
        >
          <span className={id === shown ? "font-[650]" : ""}>{name}</span>
          {note && <span className="flex items-center gap-1 text-quiet">{note}</span>}
        </button>
      ))}
    </div>
  );
}

type PartPanelProps = ComponentProps<"div"> & { id: string; shown: string };

/** What belongs to a tab. A hidden one keeps what a person wrote. */
export const PartPanel = ({ id, shown, ...rest }: PartPanelProps) => (
  <div
    role="tabpanel"
    id={`part-${id}`}
    aria-labelledby={`tab-${id}`}
    hidden={id !== shown}
    {...rest}
  />
);
