import type { HealthReport } from "./health/health.js";

export type Session = { issue: number; title: string } & (
  | { state: "needs-you" }
  | { state: "merged"; when: string }
);

export type Workspace = {
  id: string;
  sprint: { number: number; done: number; total: number } | null;
  sessions: Session[];
};

export type Tab = { id: string; title: string; to: string; needsYou?: boolean };

/** Everything that the page asks the local server. Today only `fixture.ts` answers. */
export type Studio = {
  workspaces(): Promise<Workspace[]>;
  /** `null` when no check has run in this workspace. */
  health(workspace: string): Promise<HealthReport | null>;
  tabs(workspace: string): Promise<Tab[]>;
};
