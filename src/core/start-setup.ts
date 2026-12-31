import { stringify } from "yaml";
import {
  type Config,
  parseConfig,
  reviewerOf,
  type StartSetup,
  startSetupSchema,
} from "./config.js";
import { codeBlock } from "./failure.js";
import { allowedAgent } from "./other-agents.js";

type Agent = Config["agent"];

/** A comment on the issue. `author` is the id of the account, or `undefined` when it is gone. */
export type StartComment = {
  author: number | undefined;
  body: string;
  createdAt: string;
  updatedAt: string;
};

const TITLE = "**Setup of the next run.**";
/** The comment comes right before the label, so an older one was for another start. */
export const START_WINDOW_MS = 5 * 60_000;
/** Two times of GitHub can differ a little. A choice that is lost would start another setup. */
const SKEW_MS = 60_000;

/** The comment that a person writes, through `forge ui`, right before the label. */
export function writeStartSetup(setup: StartSetup): string {
  const { by, agent, later_rounds } = startSetupSchema.parse(setup);
  const who = {
    forgedev: "ForgeDev suggested it, and a person accepted it.",
    person: "A person chose it.",
    trial: "It is a trial of a cheaper setup, so that ForgeDev learns from it.",
    automatic: undefined,
  }[by];
  if (!who) throw new StartSetupError("Only the gate chooses by itself, and it writes no comment.");
  const shown = stringify({ agent, ...(later_rounds && { later_rounds }) }, { lineWidth: 0 });
  // Without ">" no value can end the comment that nobody sees.
  const data = JSON.stringify({ agent, later_rounds, by }).replaceAll(">", "\\u003e");
  return `${TITLE} ${who} The rest comes from \`forge.yml\`.\n\n${codeBlock(shown.trimEnd())}\n\n<!-- forge:setup ${data} -->`;
}

/**
 * The setup for a run, or `undefined` when the person who started it chose none. Only that person
 * counts, with a comment that nobody changed later and that shows exactly what it does. Throws a
 * `StartSetupError` instead of a guess.
 */
export function readStartSetup(
  comments: StartComment[],
  { sender, at }: { sender: number; at: string },
): StartSetup | undefined {
  const start = Date.parse(at);
  const own = comments.filter(({ author, body, createdAt }) => {
    const before = start - Date.parse(createdAt);
    return (
      author === sender && body.startsWith(TITLE) && before >= -SKEW_MS && before <= START_WINDOW_MS
    );
  });
  const last = own.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
  if (!last) return undefined;
  if (last.createdAt !== last.updatedAt) {
    throw new StartSetupError("The comment with the setup was changed after it was written.");
  }
  const body = last.body.replace(/\r\n/g, "\n").trimEnd();
  const [, data = ""] = /\n<!-- forge:setup (\{.*\}) -->$/.exec(body) ?? [];
  try {
    const setup = startSetupSchema.parse(JSON.parse(data));
    // The visible part must say the same, because a person decides by that.
    if (writeStartSetup(setup) === body) return setup;
  } catch {
    // The same as a wrong text.
  }
  throw new StartSetupError("The comment with the setup is not as Forge writes it.");
}

export class StartSetupError extends Error {
  override name = "StartSetupError";
}

/** Why this setup cannot be used with the `forge.yml` of the base, or `undefined` when it can. */
export function setupProblem({ agent, later_rounds }: StartSetup, file: Config) {
  const allowed = allowedAgent(file, agent.runtime);
  if (!allowed) {
    const names = [file.agent, ...(file.other_agents ?? [])].map(({ runtime }) => `"${runtime}"`);
    return `It names the agent "${agent.runtime}", and \`forge.yml\` has ${names.join(", ")}.`;
  }
  const limits = numbersOf(allowed);
  for (const [key, value] of numbersOf(agent)) {
    const limit = limits.get(key);
    if (limit === undefined || value > limit) {
      return `Its \`${key}\` is ${value}, and \`forge.yml\` allows at most ${limit ?? "nothing"}.`;
    }
  }
  try {
    parseConfig(JSON.stringify({ agent, later_rounds }));
  } catch {
    return "Its values do not fit together.";
  }
  return undefined;
}

const isOther = (file: Config, { agent }: StartSetup) => agent.runtime !== file.agent.runtime;

/** The settings of a run with this setup. */
export function withSetupOf(file: Config, setup: StartSetup | undefined): Config {
  if (!setup) return file;
  const { agent, later_rounds } = setup;
  // The model and effort of the reviewer are for the agent of the file.
  const review = isOther(file, setup) ? file.review !== false : file.review;
  return { ...file, agent, later_rounds, review };
}

/**
 * The reviewer stays the one of `forge.yml`, but with the limits of this run. With another agent it
 * is that one, because the job has only its program and key.
 */
export function reviewerFor(file: Config, setup: StartSetup | undefined): Agent {
  if (!setup) return reviewerOf(file);
  if (isOther(file, setup)) return setup.agent;
  return withLimits(reviewerOf(file), setup.agent, (_, limit) => limit);
}

const numbersOf = (agent: Agent) =>
  new Map(
    Object.entries(agent).flatMap(([key, value]) =>
      typeof value === "number" ? [[key, value] as const] : [],
    ),
  );

/** The values with other limits. Each number of them has the same name in `other`. */
export function withLimits(
  values: Agent,
  other: Agent,
  choose: (value: number, limit: number) => number,
): Agent {
  const limits = numbersOf(other);
  const agent = Object.entries(values).map(([key, value]) => {
    const limit = limits.get(key);
    return [key, typeof value === "number" && limit !== undefined ? choose(value, limit) : value];
  });
  return parseConfig(JSON.stringify({ agent: Object.fromEntries(agent) })).agent;
}
