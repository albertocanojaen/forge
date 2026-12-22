import { z } from "zod";
import { ConfigError, parseConfig, type Runtime } from "./config.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "./work-item.js";

export const READY_LABEL = "forge:ready";

/** What the gate needs from GitHub. Every call must reject when GitHub does not give a clear answer. */
export type GateGitHub = {
  /** The permission of a person on the repo. `userId` guards against a login that changed hands. */
  permissionOf(login: string, userId: number): Promise<string>;
  /** The text of a file at a commit, or `undefined` when that commit does not have it. */
  readFile(path: string, ref: string): Promise<string | undefined>;
};

export type GateInput = {
  /** The untrusted payload of the `issues` event. */
  event: unknown;
  /** The commit the run started from. Everything is read from it. */
  baseSha: string;
  github: GateGitHub;
};

export type GateResult =
  { allowed: true; workItem: WorkItem; runtime: Runtime } | { allowed: false; reason: string };

const labelEventSchema = z.object({
  action: z.literal("labeled"),
  label: z.object({ name: z.literal(READY_LABEL) }),
  // The text as it was when the label was added, so a later edit cannot get into the run.
  issue: z.object({ number: z.int().positive(), title: z.string(), body: z.string().nullable() }),
  sender: z.object({
    id: z.int().positive(),
    login: z.string().regex(/^[A-Za-z0-9_-]+(\[bot\])?$/),
  }),
});

/** GitHub reports "maintain" as "write" and "triage" as "read". Anything else is a no. */
const CAN_WRITE: readonly string[] = ["admin", "write"];

/** Decides if a run may start. Every answer that is not a clear yes is a no. */
export async function runGate({ event, baseSha, github }: GateInput): Promise<GateResult> {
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

  let permission: string;
  try {
    permission = await github.permissionOf(sender.login, sender.id);
  } catch {
    return refuse(
      `Forge did not start, because it could not check if @${sender.login} has write access to this repo. Remove the label \`${READY_LABEL}\` and add it again to retry.`,
    );
  }
  if (!CAN_WRITE.includes(permission)) {
    return refuse(
      `Thanks for your interest, @${sender.login}! Forge did not start, because only people with write access to this repo can start a run. A maintainer can review this issue, remove the label \`${READY_LABEL}\` and add it again.`,
    );
  }

  try {
    const { agent } = parseConfig(await github.readFile("forge.yml", baseSha));
    const workItem = parseWorkItem({
      issue: issue.number,
      title: issue.title,
      body: issue.body,
      baseSha,
    });
    return { allowed: true, workItem, runtime: agent.runtime };
  } catch (error) {
    if (error instanceof WorkItemError || error instanceof ConfigError) {
      return refuse(`Forge did not start. ${error.message}`);
    }
    return refuse(
      `Forge did not start, because it could not read \`forge.yml\` or this issue. Remove the label \`${READY_LABEL}\` and add it again to retry.`,
    );
  }
}
