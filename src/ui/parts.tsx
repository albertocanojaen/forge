import { type ReactNode, useState } from "react";

/** Text with `code` in it, as the messages of Forge have. */
export function Text({ children }: { children: string }) {
  return children.split("`").map((part, i) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts have no other name.
    i % 2 ? <code key={i}>{part}</code> : part,
  );
}

export function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="problem" role="alert">
      <p>
        <Text>{text}</Text>
      </p>
      {retry && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Only pages of GitHub, whatever the answer says. */
type OutProps = { href: string; children: ReactNode; className?: string | undefined };
export function Out({ href, children, className }: OutProps) {
  if (!href.startsWith("https://github.com/")) return children;
  return (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** A command for a terminal. */
export function Command({ children }: { children: string }) {
  const [word, setWord] = useState("Copy");
  const copy = () =>
    navigator.clipboard.writeText(children).then(
      () => setWord("Copied"),
      () => setWord("Select it to copy"),
    );
  return (
    <div className="command">
      <code>{children}</code>
      <button type="button" onClick={copy} aria-live="polite">
        {word}
      </button>
    </div>
  );
}

type TabsProps = {
  views: readonly (readonly [path: string, name: string])[];
  view: string;
  link: (path: string) => string;
};
export const Tabs = ({ views, view, link }: TabsProps) => (
  <div className="tabs">
    {views.map(([path, name]) => (
      <a
        key={path}
        className="tab"
        href={link(path)}
        aria-current={view === path ? "page" : undefined}
      >
        {name}
      </a>
    ))}
  </div>
);

export const Skeleton = ({ rows }: { rows: number }) => (
  <div className="skeleton" role="status" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: all rows are the same.
      <span key={i} />
    ))}
  </div>
);

const ICONS = {
  panel: <path d="M2.5 3.5h11v9h-11zM10 3.5v9" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  again: <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v2.8h-2.8" />,
  system: <path d="M2.5 3h11v7.5h-11zM6 13.5h4M8 10.5v3" />,
  light: (
    <path d="M8 5.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
  ),
  dark: <path d="M13 9.6A5.5 5.5 0 0 1 6.4 3 5.5 5.5 0 1 0 13 9.6" />,
  plus: <path d="M8 3v10M3 8h10" />,
  open: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  waiting: <circle cx="8" cy="8" r="5.5" strokeDasharray="2.2 2.4" />,
  running: <path d="M8 2.5A5.5 5.5 0 1 1 2.5 8" />,
  stopped: <path d="M5.5 2.5h5l3 3v5l-3 3h-5l-3-3v-5zM6 6l4 4M10 6l-4 4" />,
  check: <path d="M8 2.5 14 13H2zM8 6.5v3M8 11.2v.3" />,
  review: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M5.5 8.2l1.8 1.8 3.2-3.6" />,
  merged: <path d="m3 8.5 3.2 3.2L13 5" />,
  closed: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M5.5 8h5" />,
};
export const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg className={`icon ${name}`} viewBox="0 0 16 16" aria-hidden="true">
    {ICONS[name]}
  </svg>
);
