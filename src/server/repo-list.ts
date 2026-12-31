import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { type Autopilot, autopilotSchema } from "../core/autopilot.js";
import { agentSchema } from "../core/config.js";
import { type Grant, grantSchema } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { type OwnTemplate, ownTemplateSchema } from "../core/harness-templates.js";
import { type Unattended, unattendedSchema } from "../core/unattended.js";
import type { Group } from "../github/starter.js";

export const repoName = z
  .string()
  .max(200)
  .regex(/^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/);

/** Without "/" and "#", because the name is a part of the address of the page. */
const workspaceName = z
  .string()
  .trim()
  .regex(/^[^\p{C}/#]{1,60}$/u, 'A name has 1 to 60 characters, without "/" and "#".');
export const workspaceSchema = z.object({
  name: workspaceName,
  repos: z.array(repoName).default([]),
  /** How many runs may go on at once. */
  parallel: z.int().min(1).max(20).default(2),
  /** Dollars for the runs of a month. Without it there is no limit. */
  budget: z.number().positive().max(1_000_000).optional(),
  /** What its runs should use. Only `forge.yml` counts, so a pull request takes it to each repo. */
  agent: agentSchema.optional(),
  /** Others that a person can choose for a story. Without it, those of each repo stay. */
  other_agents: z.array(agentSchema).optional(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

// Other keys stay, because later versions of Forge can add some.
const schema = z.looseObject({
  repos: z.array(repoName).default([]),
  workspaces: z.array(workspaceSchema).optional(),
  /** The repos where a person let the service start stories by itself. */
  autopilot: z.array(autopilotSchema).optional(),
  /** The repos where a person lets Forge count the tokens of their own sessions of Claude Code. */
  sessions: z.array(repoName).optional(),
  /** The repos whose stories a person lets run on this computer. */
  local: z.array(grantSchema).optional(),
  /** The repos where the service may start approved stories on this computer by itself. */
  unattended: z.array(unattendedSchema).optional(),
  /** How many of them may run at once. */
  workers: z.int().min(1).max(16).optional(),
  /** Repos to make new projects from, at the commit that the person saw. */
  templates: z
    .array(z.object({ repo: repoName, sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/) }))
    .optional(),
  /** The teams of agents that a person saved, for the harness of any repo. */
  harness_templates: z.array(ownTemplateSchema).optional(),
});
type Settings = z.infer<typeof schema>;

/** The one file with the settings of `forge ui`. */
export function configFile(environment: NodeJS.ProcessEnv): string {
  const { XDG_CONFIG_HOME: folder = "" } = environment;
  return join(isAbsolute(folder) ? folder : join(homedir(), ".config"), "forge/config.yaml");
}

/** Where Forge keeps the plans of the agents and the projects that it is creating. */
export function dataFolder(environment: NodeJS.ProcessEnv): string {
  const { XDG_DATA_HOME: folder = "" } = environment;
  return join(isAbsolute(folder) ? folder : join(homedir(), ".local/share"), "forge");
}

/** The repos on the page. Every call reads the file, so a person can edit it too. */
export function createRepoList(file: string) {
  function read(): Settings {
    let source = "";
    try {
      source = readFileSync(file, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw new ExplainedError(`Forge cannot read ${file}. Check its permissions and try again.`);
      }
    }
    try {
      return schema.parse(parse(source) ?? {});
    } catch {
      throw new ExplainedError(
        `${file} is not valid. It needs a list "repos" with names such as "owner/name", and each of its "workspaces" needs a "name". Fix it, or delete it to start again.`,
      );
    }
  }
  function change(edit: (settings: Settings) => Partial<Settings>): Settings {
    const old = read();
    const settings = { ...old, ...edit(old) };
    settings.repos.sort((a, b) => a.localeCompare(b));
    const temporary = `${file}.${process.pid}`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      // In one step, so that the list is never half written.
      writeFileSync(temporary, stringify(settings), { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      rmSync(temporary, { force: true });
      throw new ExplainedError(`Forge cannot write ${file}. Check its permissions and try again.`);
    }
    return settings;
  }
  // GitHub does not look at capitals in names.
  const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const without = (repos: string[], gone: string[]) =>
    repos.filter((repo) => !gone.some((other) => isSame(repo, other)));
  return {
    read: () => read().repos,
    /** Adds a repo to a workspace. Without a name, that is the only one, or where it is already. */
    add: (repo: string, name?: string) =>
      change(({ repos, workspaces = [] }) => {
        const old = workspaces.find((one) => one.repos.some((other) => isSame(other, repo)));
        const only = workspaces.length === 1 ? workspaces[0] : undefined;
        const to = name === undefined ? (old ?? only) : workspaces.find((one) => one.name === name);
        if (!to) {
          throw new ExplainedError(
            workspaces.length === 0
              ? "Make a workspace first. Every repo belongs to one."
              : `Choose the workspace for ${repo}, and reload the page when it is not there.`,
          );
        }
        return {
          repos: [...without(repos, [repo]), repo],
          workspaces: workspaces.map((one) => {
            const rest = without(one.repos, [repo]);
            return { ...one, repos: one === to ? [...rest, repo] : rest };
          }),
        };
      }).repos,
    remove: (repo: string) =>
      change(({ repos, workspaces, autopilot, sessions, unattended }) => ({
        repos: without(repos, [repo]),
        ...(sessions && { sessions: without(sessions, [repo]) }),
        ...(autopilot && { autopilot: autopilot.filter((one) => !isSame(one.repo, repo)) }),
        ...(unattended && { unattended: unattended.filter((one) => !isSame(one.repo, repo)) }),
        ...(workspaces && {
          workspaces: workspaces.map((one) => ({ ...one, repos: without(one.repos, [repo]) })),
        }),
      })).repos,
    /** Only of repos that are in the list. */
    autopilots: () => {
      const { repos, autopilot = [] } = read();
      return autopilot.filter((one) => repos.some((repo) => isSame(repo, one.repo)));
    },
    /** `edit` gets what is there now. Without an answer, it is off for this repo. */
    setAutopilot: (repo: string, edit: (old: Autopilot | undefined) => Autopilot | undefined) =>
      change(({ autopilot = [] }) => {
        const next = edit(autopilot.find((one) => isSame(one.repo, repo)));
        const others = autopilot.filter((one) => !isSame(one.repo, repo));
        return { autopilot: next ? [...others, next] : others };
      }),
    grants: () => read().local ?? [],
    /** Without a grant, no story of this repo runs on this computer any more. */
    setGrant: (repo: string, grant?: Grant) =>
      change(({ local = [], unattended = [] }) => ({
        local: [...local.filter((one) => !isSame(one.repo, repo)), ...(grant ? [grant] : [])],
        // Without the permission, also no start by itself, also when a person allows it again.
        ...(!grant && { unattended: unattended.filter((one) => !isSame(one.repo, repo)) }),
      })),
    /** Only of repos that are in the list. */
    unattended: () => {
      const { repos, unattended = [] } = read();
      return unattended.filter((one) => repos.some((repo) => isSame(repo, one.repo)));
    },
    /** `edit` gets what is there now. Without an answer, it is off for this repo. */
    setUnattended: (repo: string, edit: (old?: Unattended) => Unattended | undefined) =>
      change(({ unattended = [] }) => {
        const next = edit(unattended.find((one) => isSame(one.repo, repo)));
        const others = unattended.filter((one) => !isSame(one.repo, repo));
        return { unattended: next ? [...others, next] : others };
      }),
    workers: () => read().workers ?? 1,
    setWorkers: (workers: number) => change(() => ({ workers })),
    countsSessions: (repo: string) => (read().sessions ?? []).some((one) => isSame(one, repo)),
    setSessions: (repo: string, on: boolean) =>
      change(({ sessions = [] }) => ({
        sessions: [...without(sessions, [repo]), ...(on ? [repo] : [])],
      })),
    /** The repos that share a limit with this one. One from an older Forge can have no workspace. */
    groupOf(repo: string): Group {
      const { repos, workspaces = [] } = read();
      if (!repos.some((other) => isSame(other, repo))) {
        throw new ExplainedError(`${repo} is not in your list. Add it first.`);
      }
      const group = workspaces.find((one) => one.repos.some((other) => isSame(other, repo)));
      return group ?? { repos: [repo], parallel: 2 };
    },
    templates: () => read().templates ?? [],
    /** Adds a template, or its new commit. Without a commit it is removed. */
    setTemplate: (repo: string, sha?: string) =>
      change(({ templates = [] }) => ({
        templates: [
          ...templates.filter((one) => !isSame(one.repo, repo)),
          ...(sha ? [{ repo, sha }] : []),
        ],
      })),
    harnessTemplates: () => read().harness_templates ?? [],
    /** Another one with the same name goes away. */
    saveHarnessTemplate: (one: OwnTemplate) =>
      change(({ harness_templates: all = [] }) => ({
        harness_templates: [...all.filter(({ name }) => !isSame(name, one.name)), one].sort(
          (a, b) => a.name.localeCompare(b.name),
        ),
      })),
    dropHarnessTemplate: (name: string) =>
      change(({ harness_templates: all = [] }) => ({
        harness_templates: all.filter((one) => !isSame(one.name, name)),
      })),
    workspaces: () => read().workspaces ?? [],
    /** The repos without a workspace, such as those from an older Forge. */
    free() {
      const { repos, workspaces = [] } = read();
      return without(
        repos,
        workspaces.flatMap((one) => one.repos),
      );
    },
    /** Writes a workspace. `was` is its name until now, or nothing for a new one. */
    save: (workspace: Workspace, was?: string) =>
      change(({ repos, workspaces = [] }) => {
        const others = workspaces.filter(({ name }) => name !== was);
        if (was !== undefined && others.length === workspaces.length) {
          throw new ExplainedError(`There is no workspace "${was}" any more. Reload the page.`);
        }
        if (others.some(({ name }) => isSame(name, workspace.name))) {
          throw new ExplainedError(
            `There is already a workspace "${workspace.name}". Choose another name.`,
          );
        }
        const before = workspaces.find(({ name }) => name === was)?.repos ?? [];
        const [left] = without(before, workspace.repos);
        if (left) {
          throw new ExplainedError(
            `${left} would have no workspace. Choose it in another workspace, or remove it from Forge in its configuration.`,
          );
        }
        // A repo is in one workspace, so that only one limit counts for it.
        const rest = others.map((one) => ({ ...one, repos: without(one.repos, workspace.repos) }));
        return {
          repos: [...without(repos, workspace.repos), ...workspace.repos],
          workspaces: [...rest, workspace].sort((a, b) => a.name.localeCompare(b.name)),
        };
      }).workspaces ?? [],
    /** Gives ways to put back what a change takes away now. What changed after it stays. */
    before() {
      const old = read();
      return {
        repo: (repo: string) =>
          change((now) => {
            const of = <T extends { repo: string }>(all: T[] = []) =>
              all.filter((one) => isSame(one.repo, repo));
            const group = old.workspaces?.find((one) => one.repos.some((r) => isSame(r, repo)));
            const isIn = now.workspaces?.some((one) => one.repos.some((r) => isSame(r, repo)));
            return {
              repos: [...without(now.repos, [repo]), repo],
              ...(old.sessions?.some((one) => isSame(one, repo)) && {
                sessions: [...without(now.sessions ?? [], [repo]), repo],
              }),
              ...(of(old.autopilot).length > 0 &&
                of(now.autopilot).length === 0 && {
                  autopilot: [...(now.autopilot ?? []), ...of(old.autopilot)],
                }),
              ...(now.workspaces &&
                !isIn && {
                  workspaces: now.workspaces.map((one) =>
                    one.name === group?.name ? { ...one, repos: [...one.repos, repo] } : one,
                  ),
                }),
            };
          }),
        autopilot: (repo: string) =>
          change(({ autopilot = [] }) => {
            if (autopilot.some((one) => isSame(one.repo, repo))) return {};
            const gone = (old.autopilot ?? []).filter((one) => isSame(one.repo, repo));
            return { autopilot: [...autopilot, ...gone] };
          }),
        harnessTemplate: (name: string) =>
          change(({ harness_templates: all = [] }) => {
            const gone = old.harness_templates?.find((one) => isSame(one.name, name));
            if (!gone || all.some((one) => isSame(one.name, name))) return {};
            return { harness_templates: [...all, gone] };
          }),
        workspace: (name: string) =>
          change(({ repos, workspaces = [] }) => {
            const gone = old.workspaces?.find((one) => one.name === name);
            if (!gone || workspaces.some((one) => isSame(one.name, name))) return {};
            const taken = workspaces.flatMap((one) => one.repos);
            const left = without(gone.repos, taken).filter((one) =>
              repos.some((repo) => isSame(repo, one)),
            );
            const all = [...workspaces, { ...gone, repos: left }];
            return { workspaces: all.sort((a, b) => a.name.localeCompare(b.name)) };
          }),
      };
    },
    /** Only an empty one, because every repo belongs to a workspace. */
    drop: (name: string) =>
      change(({ workspaces = [] }) => {
        if (workspaces.some((one) => one.name === name && one.repos.length > 0)) {
          throw new ExplainedError(
            `${name} still has repos. Choose them in another workspace first, or remove them from Forge.`,
          );
        }
        return { workspaces: workspaces.filter((one) => one.name !== name) };
      }).workspaces ?? [],
  };
}
export type RepoList = ReturnType<typeof createRepoList>;
