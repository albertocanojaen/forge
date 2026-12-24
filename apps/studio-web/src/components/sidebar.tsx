import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import logoDark from "../../../../assets/logo/logo-dark.svg";
import logoLight from "../../../../assets/logo/logo-light.svg";
import { cn } from "../cn.js";
import { failures } from "../health/health.js";
import { healthQuery, workspacesQuery } from "../queries.js";
import type { Session, Workspace } from "../studio.js";
import { switchTheme } from "../theme.js";
import { Button, IconButton } from "./button.js";
import { Icon } from "./icon.js";

export function Logo() {
  return (
    <>
      <img src={logoLight} alt="Forge" className="on-light h-[26px] w-[87px]" />
      <img src={logoDark} alt="Forge" className="on-dark h-[26px] w-[87px]" />
    </>
  );
}

export function Sidebar() {
  const { data: workspaces = [] } = useQuery(workspacesQuery);
  return (
    <nav
      aria-label="Workspaces"
      className="flex h-full w-[264px] flex-none flex-col border-r border-line bg-soft"
    >
      <div className="flex h-14 flex-none items-center justify-between pr-3 pl-5">
        <Logo />
        <IconButton icon="search" label="Search" />
      </div>
      <div className="flex-none px-3 pt-1 pb-4">
        <Button className="w-full gap-2.5 bg-bg px-3">
          <Icon name="plus" />
          New session
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3">
        {workspaces.map((workspace, index) => (
          <WorkspaceRows key={workspace.id} workspace={workspace} first={index === 0} />
        ))}
        <Link to="/new" className="flex h-9 flex-none items-center gap-2 px-2 hover:underline">
          <Icon name="plus" size={16} />
          New workspace
        </Link>
      </div>
      <div className="box-content flex h-14 flex-none items-center justify-between border-t border-line pr-3 pl-5">
        <div className="flex flex-col leading-[18px]">
          <span className="font-semibold">This computer</span>
          <span className="text-[13px] text-quiet">Online, port 4317</span>
        </div>
        <IconButton
          icon="theme"
          label="Switch theme"
          onClick={() => switchTheme(document.documentElement, localStorage)}
        />
      </div>
    </nav>
  );
}

function WorkspaceRows({ workspace, first }: { workspace: Workspace; first: boolean }) {
  const { ws: current } = useParams({ strict: false });
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? workspace.id === current;
  const { data: report } = useQuery({ ...healthQuery(workspace.id), enabled: open });
  const failed = report ? failures(report) : 0;
  const params = { ws: workspace.id };
  const { sprint, sessions } = workspace;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
        className={cn(
          "flex h-9 flex-none items-center gap-2 px-2 text-left font-[650] hover:underline",
          !first && "mt-3.5",
        )}
      >
        <Icon name={open ? "down" : "right"} size={16} />
        {workspace.id}
      </button>
      {open && (
        <>
          <Link to="/w/$ws/spec" params={params} className={ROW}>
            Spec
          </Link>
          {sprint && (
            <Link
              to="/w/$ws/sprint/$n"
              params={{ ...params, n: String(sprint.number) }}
              className={ROW}
            >
              Sprint {sprint.number}
              <Note>{`${sprint.done} of ${sprint.total}`}</Note>
            </Link>
          )}
          <Link to="/w/$ws/harness" params={params} className={ROW}>
            Harness
          </Link>
          <Link to="/w/$ws/health" params={params} className={ROW}>
            Health
            {failed > 0 && <Note className="text-bad">{`${failed} failed`}</Note>}
          </Link>
          {sessions.length > 0 && (
            <div className="mt-3.5 flex h-7 flex-none items-center pr-2 pl-8 text-[13px] text-quiet">
              Sessions
            </div>
          )}
          {sessions.map((session) => (
            <SessionRow key={session.issue} workspace={workspace.id} session={session} />
          ))}
        </>
      )}
    </>
  );
}

const ROW =
  "flex h-9 flex-none items-center justify-between gap-2.5 pr-2 pl-8 hover:underline aria-[current=page]:bg-selected aria-[current=page]:font-semibold";

const Note = ({ className, children }: { className?: string; children: ReactNode }) => (
  <span className={cn("text-[13px] text-quiet", className)}>{children}</span>
);

function SessionRow({ workspace, session }: { workspace: string; session: Session }) {
  const waits = session.state === "needs-you";
  return (
    <Link
      to="/w/$ws/s/$issue"
      params={{ ws: workspace, issue: String(session.issue) }}
      className="flex h-13 flex-none flex-col justify-center pr-2 pl-8 hover:underline aria-[current=page]:bg-selected"
    >
      <span className={cn("truncate", waits && "font-semibold")}>{session.title}</span>
      <span className="flex items-center gap-1.5 text-[13px] leading-[18px] text-quiet">
        {waits && <span className="size-2 bg-signal" />}
        {waits ? "Needs you" : `Merged ${session.when}`}
      </span>
    </Link>
  );
}
