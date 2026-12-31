import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type Config, ConfigError, parseConfig, type Runtime, type StartSetup } from "./config.js";
import type { Try } from "./experience.js";
import { kindOf } from "./kind.js";
import { messagesIn } from "./messages.js";
import { type OpenPullRequest, openPullsProblem, workBranch } from "./open-pulls.js";
import { budgetOf, dollarsOf } from "./rounds.js";
import { chooseSetup } from "./route.js";
import {
  readStartSetup,
  type StartComment,
  StartSetupError,
  setupProblem,
  withSetupOf,
} from "./start-setup.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "./work-item.js";

export const READY_LABEL = "forge:ready";

/** What the gate needs from GitHub. Every call must reject when GitHub does not give a clear answer. */
export type GateGitHub = {
  /** The permission of a person on the repo. `userId` guards against a login that changed hands. */
  permissionOf(login: string, userId: number): Promise<string>;
  /** The text of a file at a commit, or `undefined` when that commit does not have it. */
  readFile(path: string, ref: string): Promise<string | undefined>;
  /** The newest commit of a branch, or `undefined` when there is no such branch. */
  branchTip(branch: string): Promise<string | undefined>;
  /** The open PRs of a branch in this repo. */
  openPullRequests(branch: string): Promise<OpenPullRequest[]>;
  /**
   * What the text of an issue names under "Blocked by" and is still open, such as "#4". Only in this
   * repo, because the token of the job cannot see other private ones.
   */
  openBlockers(body: string): Promise<string[]>;
  /** The comments of an issue that were written or changed shortly before this time, or later. */
  commentsBefore(issue: number, at: string): Promise<StartComment[]>;
};

export type GateInput = {
  /** The untrusted payload of the `issues` event. */
  event: unknown;
  /** The commit of the default branch that the run started from. Its `forge.yml` names the base. */
  baseSha: string;
  defaultBranch: string;
  github: GateGitHub;
  /**
   * How the finished stories of the repo went, for a choice without a person. It rejects when nobody
   * knows. Without it, a run always has the setup of `forge.yml` or of a person.
   */
  tries?: () => Promise<Try[]>;
  /** For a person who starts a run without a label: how to try again. */
  again?: string;
};

/**
 * The run works from `workItem.baseSha`, a commit of `baseBranch`, and its PR goes to that branch.
 * `runtime` is the agent in the `forge.yml` of that commit, and `review` says if a second one judges
 * the result. `budget` is in dollars for all rounds, when the agent has such a limit. `goOn` when a
 * person sent a message about the work on the open PR, so the agent starts from that work.
 */
export type GateResult =
  | {
      allowed: true;
      workItem: WorkItem;
      baseBranch: string;
      runtime: Runtime;
      review: boolean;
      budget?: number | undefined;
      /** When the later rounds have a setup of their own. */
      stronger: boolean;
      goOn: boolean;
    }
  | { allowed: false; reason: string };

const labelEventSchema = z.object({
  action: z.literal("labeled"),
  label: z.object({ name: z.literal(READY_LABEL) }),
  // The text as it was when the label was added, so a later edit cannot get into the run.
  issue: z.object({
    number: z.int().positive(),
    title: z.string(),
    body: z.string().nullable(),
    labels: z.array(z.object({ name: z.string() })).default([]),
    /** When the label was added. */
    updated_at: z.iso.datetime().optional(),
  }),
  sender: z.object({
    id: z.int().positive(),
    login: z.string().regex(/^[A-Za-z0-9_-]+(\[bot\])?$/),
  }),
});

/** GitHub reports "maintain" as "write" and "triage" as "read". Anything else is a no. */
export const CAN_WRITE: readonly string[] = ["admin", "write"];

/** Decides if a run may start. Every answer that is not a clear yes is a no. */
export async function runGate(input: GateInput): Promise<GateResult> {
  const { event, github } = input;
  const parsed = labelEventSchema.safeParse(event);
  if (!parsed.success) {
    return {
      allowed: false,
      reason: `This is not a valid "${READY_LABEL}" label event. Start Forge by adding that label to an issue.`,
    };
  }
  const { issue, sender } = parsed.data;

  // The `report` job puts the reason on the issue.
  const refuse = (reason: string): GateResult => ({ allowed: false, reason });
  const { again = `Remove the label \`${READY_LABEL}\` and add it again` } = input;

  let permission: string;
  try {
    permission = await github.permissionOf(sender.login, sender.id);
  } catch {
    return refuse(
      `Forge did not start, because it could not check if @${sender.login} has write access to this repo. ${again} to retry.`,
    );
  }
  if (!CAN_WRITE.includes(permission)) {
    return refuse(
      `Thanks for your interest, @${sender.login}! Forge did not start, because only people with write access to this repo can start a run. A maintainer can review this issue, remove the label \`${READY_LABEL}\` and add it again.`,
    );
  }

  let workItem: WorkItem;
  let baseBranch: string;
  let file: Config;
  try {
    const base = await findBase(input);
    ({ baseBranch, config: file } = base);
    const kind = kindOf({ title: issue.title, labels: issue.labels.map(({ name }) => name) });
    workItem = {
      ...parseWorkItem({
        issue: issue.number,
        title: issue.title,
        body: issue.body,
        baseSha: base.baseSha,
      }),
      ...(kind !== "unknown" && { kind }),
    };
  } catch (error) {
    if (error instanceof WorkItemError || error instanceof ConfigError) {
      return refuse(`Forge did not start. ${error.message}`);
    }
    return refuse(
      `Forge did not start, because it could not read \`forge.yml\` or this issue. ${again} to retry.`,
    );
  }

  let setup: StartSetup | undefined;
  if (issue.updated_at) {
    const at = issue.updated_at;
    try {
      const comments = await github.commentsBefore(issue.number, at);
      setup = readStartSetup(comments, { sender: sender.id, at });
    } catch (error) {
      const why =
        error instanceof StartSetupError ? error.message : "It could not read the comments.";
      return refuse(
        `Forge did not start, because it does not know which setup you chose. ${why} Start the story again from \`forge ui\`, or wait 5 minutes, remove the label \`${READY_LABEL}\` and add it again to use the setup of \`forge.yml\`.`,
      );
    }
    const wrong = setup && setupProblem(setup, file);
    if (wrong) {
      return refuse(
        `Forge did not start, because the chosen setup is not allowed. ${wrong} Choose another one, or change \`forge.yml\`, and start the story again.`,
      );
    }
    if (setup) workItem = { ...workItem, setup };
  }

  if (!setup && input.tries && file.forgedev?.choice === "automatic") {
    const chosen = await chooseAlone(workItem, issue, file, input.tries);
    setup = chosen.setup;
    workItem = { ...workItem, ...chosen };
  }

  let waitsFor: string[];
  try {
    waitsFor = await github.openBlockers(issue.body ?? "");
  } catch {
    return refuse(
      `Forge did not start, because it could not check what this issue waits for. ${again} to retry.`,
    );
  }
  if (waitsFor.length > 0) {
    return refuse(
      `Forge did not start, because this issue waits for ${waitsFor.join(", ")}. Finish that first, or correct "Blocked by" in the issue. ${again} after that.`,
    );
  }

  // `publish` checks this again. Here it saves the cost of a run that cannot be published.
  const branch = workBranch(issue.number);
  let pulls: OpenPullRequest[];
  try {
    pulls = await github.openPullRequests(branch);
  } catch {
    return refuse(
      `Forge did not start, because it could not look for open pull requests of \`${branch}\`. Check that the workflow gives \`pull-requests\` access. ${again} to retry.`,
    );
  }
  const problem = openPullsProblem(pulls, branch, baseBranch);
  if (problem) return refuse(`Forge did not start. ${problem}`);
  const goOn = pulls.length > 0 && messagesIn(issue.body ?? "").length > 0;
  return { allowed: true, workItem, baseBranch, ...agentOf(withSetupOf(file, setup)), goOn };
}

/** What ForgeDev takes for a story when no person chose. A problem never stops the story. */
async function chooseAlone(
  workItem: WorkItem,
  { title, labels }: z.infer<typeof labelEventSchema>["issue"],
  file: Config,
  tries: () => Promise<Try[]>,
): Promise<Pick<WorkItem, "setup" | "decision">> {
  const fallback = "ForgeDev could not choose a setup, so this run has the one of forge.yml.";
  try {
    const kind = kindOf({ title, labels: labels.map(({ name }) => name) });
    const choice = chooseSetup({ ...workItem, kind }, file, await tries());
    const { agent, later_rounds } = file;
    if (isDeepStrictEqual(choice.setup, { agent, ...(later_rounds && { later_rounds }) })) {
      return { decision: `ForgeDev chose the setup of forge.yml. ${choice.reason}` };
    }
    const setup: StartSetup = { ...choice.setup, by: "automatic" };
    if (setupProblem(setup, file)) {
      return { decision: `${fallback} Its own choice was above the limits there.` };
    }
    const { model } = setup.agent;
    const effort = "effort" in setup.agent ? ` with ${setup.agent.effort} effort` : "";
    return { setup, decision: `ForgeDev chose ${model}${effort}. ${choice.reason}` };
  } catch {
    return { decision: `${fallback} It could not read how the finished stories went.` };
  }
}

function agentOf({ agent, review, later_rounds }: Config) {
  const dollars = dollarsOf(agent);
  return {
    stronger: later_rounds !== undefined,
    runtime: agent.runtime,
    review: review !== false,
    budget: dollars === undefined ? undefined : budgetOf(dollars, review !== false),
  };
}

/** Looks up the base once, so that all jobs use the same commit when the branch moves later. */
export async function findBase({
  baseSha,
  defaultBranch,
  github,
}: Pick<GateInput, "baseSha" | "defaultBranch"> & {
  github: Pick<GateGitHub, "readFile" | "branchTip">;
}) {
  const config = parseConfig(await github.readFile("forge.yml", baseSha));
  const { base_branch: branch } = config;
  if (!branch || branch === defaultBranch) {
    return { baseSha, baseBranch: defaultBranch, config };
  }

  const tip = await github.branchTip(branch);
  if (!tip) {
    throw new ConfigError(
      `The branch \`${branch}\` of \`base_branch\` in \`forge.yml\` does not exist. Create it, or correct the name in \`${defaultBranch}\`, and run again.`,
    );
  }
  const source = await github.readFile("forge.yml", tip);
  // The defaults would drop the limits and protected paths of the project without a word.
  if (source === undefined) {
    throw new ConfigError(
      `The branch \`${branch}\` has no \`forge.yml\`, and a run takes its settings from there. Bring the file from \`${defaultBranch}\` to \`${branch}\` and run again.`,
    );
  }
  try {
    return { baseSha: tip, baseBranch: branch, config: parseConfig(source) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    throw new ConfigError(`In the branch \`${branch}\`: ${error.message}`);
  }
}
