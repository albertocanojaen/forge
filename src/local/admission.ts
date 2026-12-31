import { z } from "zod";
import { type Config, parseConfig } from "../core/config.js";
import { configHere, type Grant, resolveMode } from "../core/execution-policy.js";
import { type GateGitHub, READY_LABEL, runGate } from "../core/gate.js";
import type { WorkItem } from "../core/work-item.js";
import type { Api } from "../github/api.js";
import { openBlockers } from "../github/blockers.js";
import { createGitHubClient } from "../github/client.js";
import { digestOf } from "../github/starter.js";
import { checkText } from "./readiness.js";

/** What the gate of a local run reads. Nothing in it can write. */
export type AdmissionGitHub = GateGitHub & {
  me(): Promise<{ id: number; login: string }>;
  defaultBranch(): Promise<string>;
  issue(number: number): Promise<{ open: boolean; title: string; body: string }>;
};

/** A story that may run here, exactly as a person saw it. */
export type Admitted = {
  repo: string;
  workItem: WorkItem;
  baseBranch: string;
  /** Of `forge.yml` in the base commit, with the agent that works here. */
  config: Config;
  /** Of the whole issue. Another letter anywhere is another text. */
  textDigest: string;
};
export type Admission = { allowed: true; story: Admitted } | { allowed: false; reason: string };

export type AdmissionInput = {
  github: AdmissionGitHub;
  repo: string;
  issue: number;
  grants: Grant[];
  /** Why this computer cannot run a worker. */
  unavailable?: string | undefined;
};

const AGAIN = "Run the command again";

/**
 * The gate of CI for a run on this computer, without a label. The same function decides both, so a
 * story that may not run there may not run here. It also asks for the permission of the person here.
 */
export async function admitLocal(input: AdmissionInput): Promise<Admission> {
  const { github, repo, issue: number, grants, unavailable } = input;
  const refuse = (reason: string): Admission => ({ allowed: false, reason });
  const { open, title, body } = await github.issue(number);
  if (!open)
    return refuse(`#${number} is not an open issue. Open it again, or choose another one.`);
  const sender = await github.me();
  const defaultBranch = await github.defaultBranch();
  const baseSha = await github.branchTip(defaultBranch);
  if (!baseSha) return refuse(`The branch \`${defaultBranch}\` of ${repo} is gone.`);
  const result = await runGate({
    // What GitHub would send. Nobody adds the label, so no workflow starts.
    event: {
      action: "labeled",
      label: { name: READY_LABEL },
      issue: { number, title, body },
      sender,
    },
    ...{ baseSha, defaultBranch, github, again: AGAIN },
  });
  if (!result.allowed) return result;
  const { workItem, baseBranch } = result;
  const file = parseConfig(await github.readFile("forge.yml", workItem.baseSha));
  const { config, setup } = configHere(file);
  const policy = resolveMode({
    ...{ repo, wanted: "local", agent: config.agent, review: config.review !== false },
    ...{ grants, unavailable },
  });
  if (!policy.allowed) return refuse(checkText({ id: policy.check, problem: policy.reason }));
  return {
    allowed: true,
    story: {
      repo,
      workItem: { ...workItem, ...(setup && { setup }) },
      baseBranch,
      config,
      textDigest: digestOf(title, body),
    },
  };
}

/** Right before a worker starts: everything again, and the same text and commit as approved. */
export async function recheck(
  approved: Pick<Admitted, "repo" | "baseBranch" | "textDigest"> & {
    workItem: Pick<WorkItem, "issue" | "baseSha">;
  },
  input: Omit<AdmissionInput, "repo" | "issue">,
): Promise<Admission> {
  const { repo, workItem, textDigest, baseBranch } = approved;
  const now = await admitLocal({ ...input, repo, issue: workItem.issue });
  if (!now.allowed) return now;
  const changed = (what: string): Admission => ({
    allowed: false,
    reason: `${what} after you approved it, so nothing started. ${AGAIN} and read it again.`,
  });
  if (now.story.textDigest !== textDigest) return changed("The issue changed");
  if (now.story.workItem.baseSha !== workItem.baseSha || now.story.baseBranch !== baseBranch) {
    return changed(`The branch \`${now.story.baseBranch}\` got new commits`);
  }
  return now;
}

const meSchema = z.object({ id: z.int().positive(), login: z.string() });
const repoSchema = z.object({ default_branch: z.string().min(1) });
const issueSchema = z.object({
  state: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  pull_request: z.unknown().optional(),
});

/** Reads GitHub with the login of the person. */
export function createAdmissionGitHub(input: {
  api: Api;
  repo: string;
  token: string;
  fetch?: typeof fetch;
}): AdmissionGitHub {
  const { api, repo, token, fetch } = input;
  const client = createGitHubClient({
    ...{ apiUrl: "https://api.github.com", repo, token, ...(fetch && { fetch }) },
  });
  const { permissionOf, readFile, branchTip, openPullRequests, commentsBefore } = client;
  return {
    ...{ permissionOf, readFile, branchTip, openPullRequests, commentsBefore },
    openBlockers: async (body) => (await openBlockers(api, repo, [body]))[0] ?? [],
    me: () => api.get("user", meSchema),
    defaultBranch: async () => (await api.get(`repos/${repo}`, repoSchema)).default_branch,
    async issue(number) {
      const { state, title, body, pull_request } = await api.get(
        `repos/${repo}/issues/${number}`,
        issueSchema,
      );
      return { open: state === "open" && !pull_request, title, body: body ?? "" };
    },
  };
}
