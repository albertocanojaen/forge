import type { ReactNode } from "react";
import logoDark from "../../../../assets/logo/logo-dark.svg";
import logoLight from "../../../../assets/logo/logo-light.svg";
import { cn } from "../cn.js";
import { Button } from "./button.js";
import { Icon, Spinner } from "./icon.js";

export const Logo = () => (
  <>
    <img src={logoLight} alt="Forge" className="on-light h-[26px] w-[87px]" />
    <img src={logoDark} alt="Forge" className="on-dark h-[26px] w-[87px]" />
  </>
);

type FrameProps = {
  /** Next to the logo. */
  top?: ReactNode;
  /** Where "New session" goes. */
  start: string;
  computer: ReactNode;
  theme: ReactNode;
  children: ReactNode;
};

export const SidebarFrame = ({ top, start, computer, theme, children }: FrameProps) => (
  <nav
    aria-label="Workspaces"
    className="flex h-full w-[264px] flex-none flex-col border-r border-line bg-soft"
  >
    <div className="flex h-14 flex-none items-center justify-between pr-3 pl-5">
      <Logo />
      {top}
    </div>
    <div className="flex-none px-3 pt-1 pb-4">
      <Button asChild className="w-full gap-2.5 bg-bg px-3">
        <a href={start}>
          <Icon name="plus" />
          New session
        </a>
      </Button>
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3">{children}</div>
    <div className="box-content flex h-14 flex-none items-center justify-between border-t border-line pr-3 pl-5">
      {computer}
      {theme}
    </div>
  </nav>
);

export const Computer = ({ href, state }: { href: string; state: string }) => (
  <a href={href} className="flex flex-col leading-[18px] hover:underline">
    <span className="font-semibold">This computer</span>
    <span className="text-[13px] text-quiet">{state}</span>
  </a>
);

export const PlusRow = ({ href, children }: { href: string; children: string }) => (
  <a
    href={href}
    className="flex h-9 flex-none items-center gap-2 px-2 hover:underline aria-[current=page]:bg-selected"
  >
    <Icon name="plus" size={16} />
    {children}
  </a>
);

export type Row = { name: string; href: string; note?: string | undefined; bad?: boolean };
export type SessionRow = {
  title: string;
  href: string;
  state: string;
  needsYou: boolean;
  running: boolean;
};

type SpaceProps = {
  name: string;
  /** The whole name, for a repo. */
  title?: string;
  href: string;
  open: boolean;
  first: boolean;
  /** An agent works in it now. */
  running: boolean;
  /** Next to the name, while the rows are hidden. */
  mark?: ReactNode;
  rows: Row[];
  sessions: SessionRow[];
  /** Whether this address is the one of the page. */
  isCurrent: (href: string) => boolean;
};

/** One repo with its screens and its newest stories. */
export function Space(props: SpaceProps) {
  const { name, title, href, open, first, running, mark, rows, sessions, isCurrent } = props;
  const current = (address: string) => (isCurrent(address) ? "page" : undefined);
  return (
    <>
      <a
        href={href}
        title={title}
        className={cn(
          "flex h-9 flex-none items-center gap-2 px-2 font-[650] hover:underline",
          !first && "mt-3.5",
        )}
      >
        <Icon name={open ? "down" : "right"} size={16} />
        <span className="min-w-0 truncate">{name}</span>
        <span className="ml-auto flex items-center gap-1.5 text-[13px] font-normal text-quiet">
          {running && (
            <span title="An agent is working">
              <Spinner size={16} />
            </span>
          )}
          {!open && mark}
        </span>
      </a>
      {open &&
        rows.map((row) => (
          <a
            key={row.href}
            href={row.href}
            aria-current={current(row.href)}
            className="flex h-9 flex-none items-center justify-between gap-2.5 pr-2 pl-8 hover:underline aria-[current=page]:bg-selected aria-[current=page]:font-semibold"
          >
            {row.name}
            {row.note && (
              <span className={cn("text-[13px]", row.bad ? "text-bad" : "text-quiet")}>
                {row.note}
              </span>
            )}
          </a>
        ))}
      {open && sessions.length > 0 && (
        <div className="mt-3.5 flex h-7 flex-none items-center pr-2 pl-8 text-[13px] text-quiet">
          Sessions
        </div>
      )}
      {open &&
        sessions.map((session) => (
          <a
            key={session.href}
            href={session.href}
            aria-current={current(session.href)}
            className="flex h-13 flex-none flex-col justify-center pr-2 pl-8 hover:underline aria-[current=page]:bg-selected"
          >
            <span className={cn("truncate", session.needsYou && "font-semibold")}>
              {session.title}
            </span>
            <span className="flex items-center gap-1.5 text-[13px] leading-[18px] text-quiet">
              {session.needsYou && <Signal />}
              {session.running && <Spinner size={14} />}
              {session.state}
            </span>
          </a>
        ))}
    </>
  );
}

/** A person must decide. It never means anything else. */
export const Signal = () => <span className="size-2 flex-none bg-signal" />;
