import type { Config, Runtime } from "./config.js";

type Agent = Config["agent"];

/** What `forge.yml` says about an agent, or `undefined` when no run may use it. */
export const allowedAgent = (
  { agent, other_agents = [] }: Pick<Config, "agent" | "other_agents">,
  runtime: Runtime,
): Agent | undefined => [agent, ...other_agents].find((one) => one.runtime === runtime);
