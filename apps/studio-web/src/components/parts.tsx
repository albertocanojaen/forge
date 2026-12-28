import { type ComponentProps, type ReactNode, useState } from "react";
import { cn } from "../cn.js";
import { Button } from "./button.js";
import { Icon } from "./icon.js";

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

/** Says what runs, for example "Reading the stories". */
export const Loading = ({ children }: { children: string }) => (
  <p role="status" className="my-4 text-quiet">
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

/** A longer text, exactly as it is. */
export const Plain = ({ className, ...rest }: ComponentProps<"pre">) => (
  <pre
    className={cn("type-code overflow-x-auto bg-soft px-4 py-3 whitespace-pre-wrap", className)}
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

type Tab = readonly [view: string, name: string];
type TabsProps = { tabs: readonly Tab[]; view: string; link: (view: string) => string };

export const Tabs = ({ tabs, view, link }: TabsProps) => (
  <div className="sticky top-0 z-2 mt-6 flex gap-7 overflow-x-auto border-b border-line bg-bg">
    {tabs.map(([path, name]) => (
      <a
        key={path}
        href={link(path)}
        aria-current={path === view ? "page" : undefined}
        className="flex h-11 flex-none items-center text-quiet hover:text-ink aria-[current=page]:font-[650] aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_0_-3px_0_var(--ink)]"
      >
        {name}
      </a>
    ))}
  </div>
);
