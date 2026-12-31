import { z } from "zod";
import type { Config, Runtime, StartSetup } from "./config.js";
import { MODES, type Mode } from "./execution.js";
import { budgetOf } from "./rounds.js";
import { withSetupOf } from "./start-setup.js";

/**
 * What a person allowed on this computer for one repo. It lives in the settings of that person and
 * never in the repo, so nobody can switch it on with a commit.
 */
export const grantSchema = z.strictObject({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  modes: z.array(z.enum(MODES)),
  /** Dollars for one run. A repo that wants more has to ask the person again. */
  max_usd: z.number().positive().max(10_000),
  since: z.iso.datetime(),
});
export type Grant = z.infer<typeof grantSchema>;

/** The agents that Forge can keep inside a worker on this computer. */
export const LOCAL_RUNTIMES: readonly Runtime[] = ["claude-code"];

/**
 * The settings of a run on this computer. When the default agent cannot run here, it is the first one
 * under `other_agents` that can, and `setup` tells the jobs so. A person sees the agent before a start.
 */
export function configHere(file: Config): { config: Config; setup?: StartSetup } {
  if (LOCAL_RUNTIMES.includes(file.agent.runtime)) return { config: file };
  const agent = file.other_agents?.find(({ runtime }) => LOCAL_RUNTIMES.includes(runtime));
  if (!agent) return { config: file };
  const setup: StartSetup = { agent, by: "person" };
  return { config: withSetupOf(file, setup), setup };
}

export type PolicyInput = {
  repo: string;
  /** What the person asked for. Without it, a run is in CI as always. */
  wanted?: Mode | undefined;
  /** Of `forge.yml` in the base commit. For this computer, the one of `configHere`. */
  agent: Config["agent"];
  /** If `forge.yml` asks for a review, which can cost as much as the agent. */
  review?: boolean;
  grants: Grant[];
  /** Why this computer cannot run a worker, or `undefined` when it can. */
  unavailable?: string | undefined;
};
export type Policy =
  | { allowed: true; mode: Mode; runtime: Runtime }
  /** `check` is the same in every place that says it. */
  | { allowed: false; check: "grant" | "runtime" | "limit" | "isolation"; reason: string };

export const grantFor = (grants: Grant[], repo: string): Grant | undefined =>
  grants.find((one) => one.repo.toLowerCase() === repo.toLowerCase());

/**
 * Where a run happens. The agent is always one that `forge.yml` allows. A no is a no: it never becomes
 * another place or another agent, because the person did not choose that.
 */
export function resolveMode(input: PolicyInput): Policy {
  const { repo, wanted = "ci", agent, review = false, grants, unavailable } = input;
  const { runtime } = agent;
  if (wanted === "ci") return { allowed: true, mode: "ci", runtime };

  const grant = grantFor(grants, repo);
  if (!grant?.modes.includes(wanted)) {
    return {
      ...{ allowed: false, check: "grant" },
      reason: `You did not allow local runs for ${repo} on this computer. Nothing in the repo can do that for you. Run \`forge local allow ${repo}\` first.`,
    };
  }
  if (!LOCAL_RUNTIMES.includes(runtime)) {
    return {
      ...{ allowed: false, check: "runtime" },
      reason: `forge.yml chooses the agent "${runtime}", and a local run supports only ${LOCAL_RUNTIMES.map((name) => `"${name}"`).join(", ")}. Allow one of them under "Other agents" in the settings of the repo, or start the story in CI.`,
    };
  }
  const most = "max_usd" in agent ? budgetOf(agent.max_usd, review) : undefined;
  if (most === undefined || most > grant.max_usd) {
    const asked =
      most === undefined ? "no limit in dollars" : `$${most}${review ? ", with its review," : ""}`;
    return {
      ...{ allowed: false, check: "limit" },
      reason: `forge.yml asks for ${asked} for a run, and you allowed at most $${grant.max_usd} for ${repo}. Lower agent.max_usd, or allow more with \`forge local allow ${repo}\`.`,
    };
  }
  if (unavailable !== undefined) {
    return {
      ...{ allowed: false, check: "isolation" },
      reason: `This computer cannot keep a worker apart: ${unavailable}`,
    };
  }
  return { allowed: true, mode: wanted, runtime };
}
