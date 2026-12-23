import type { ReactNode } from "react";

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
export function Out({ href, children }: { href: string; children: ReactNode }) {
  if (!href.startsWith("https://github.com/")) return children;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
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
