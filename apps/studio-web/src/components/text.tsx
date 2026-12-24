import type { ReactNode } from "react";

/** Shows the parts between backticks as code: "`github` has no token". */
export function Text({ children }: { children: string }) {
  let at = 0;
  return children.split("`").map((part, index) => {
    const key = at;
    at += part.length + 1;
    return index % 2 ? (
      <code key={key} className="type-code">
        {part}
      </code>
    ) : (
      part
    );
  });
}

type PageHeaderProps = { title: string; intro?: string; children?: ReactNode };

/** The title of a screen, with its main button as the child. */
export function PageHeader({ title, intro, children }: PageHeaderProps) {
  return (
    <div className="flex items-start justify-between gap-8 max-md:flex-col max-md:gap-4">
      <div>
        <h1 className="type-title">{title}</h1>
        {intro && <p className="type-body mt-1.5 max-w-[780px] text-quiet">{intro}</p>}
      </div>
      {children && <div className="flex gap-2 pt-0.5">{children}</div>}
    </div>
  );
}
