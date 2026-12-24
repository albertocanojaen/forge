import type { AgentId } from "../../../../src/agent/terminal.js";

/** What another screen asked for. Not in the address, so a link can never start an agent. */
let asked: { place: string; agent: AgentId } | undefined;

export const startOn = (place: string, agent: AgentId) => {
  asked = { place, agent };
};

/** The agent for this place, once. */
export function takeAsked(place: string): AgentId | undefined {
  if (asked?.place !== place) return undefined;
  const { agent } = asked;
  asked = undefined;
  return agent;
}
