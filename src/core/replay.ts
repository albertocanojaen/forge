import type { Config } from "./config.js";
import { ENOUGH_TO_LEARN, isWith, type Try, triesOf } from "./experience.js";
import type { PastStory } from "./history.js";
import { chooseSetup } from "./route.js";
import { parseWorkItem, type WorkItem, WorkItemError } from "./work-item.js";

type Agent = Config["agent"];

/** A finished story of a repo, with the `forge.yml` that the repo has today. */
export type OldStory = { repo: string; story: PastStory; config: Config };

export type Replayed = {
  /** Such as "o/r#4". */
  story: string;
  /** The model and effort that ForgeDev takes for the first round. */
  chosen: string;
  /** With what it really started. */
  ran: string;
  /** If the choice is the setup of `forge.yml`. */
  same: boolean;
  /** Only when the choice is what really ran. Otherwise nobody can know it. */
  result: Result | undefined;
};
type Result = { solved: boolean; usd: number | null };

type Side = { count: number; solved: number; mean: number };
export type Replay = {
  stories: Replayed[];
  /** Stories without a start, an end, a readable text or a record of who did the work. */
  left: number;
  /** Of the stories where ForgeDev takes another setup than `forge.yml`, with a known cost. */
  forgedev: Side;
  /** The ones of these that really ran with the setup of `forge.yml`. */
  file: Side;
};

/** What ForgeDev had chosen for each story, with only what was known when it started. */
export function replay(all: OldStory[]): Replay {
  const stories: Replayed[] = [];
  const forgedev: Try[] = [];
  const file: Try[] = [];
  let left = 0;
  for (const { repo, story, config } of all) {
    const [ran] = triesOf([story]);
    const item = workItemOf(story);
    if (!ran || !item || !story.startedAt) {
      left++;
      continue;
    }
    const start = Date.parse(story.startedAt);
    const before = all.flatMap(({ story: other }) =>
      other.finishedAt && Date.parse(other.finishedAt) < start ? [other] : [],
    );
    const { setup } = chooseSetup({ ...item, kind: story.kind }, config, triesOf(before));
    const same = nameOf(setup.agent) === nameOf(config.agent);
    const isChoice = isWith(ran, setup.agent);
    stories.push({
      ...{ story: `${repo}#${story.number}`, chosen: nameOf(setup.agent), same },
      ran: [ran.model ?? "unknown", ran.effort].filter(Boolean).join(" "),
      result: isChoice ? { solved: ran.solved, usd: ran.usd } : undefined,
    });
    if (same) continue;
    if (isChoice) forgedev.push(ran);
    else if (isWith(ran, config.agent)) file.push(ran);
  }
  return { stories, left, forgedev: sideOf(forgedev), file: sideOf(file) };
}

function workItemOf({ number, title, body = "" }: PastStory): WorkItem | undefined {
  try {
    return parseWorkItem({ issue: number, title, body, baseSha: "0".repeat(40) });
  } catch (error) {
    if (error instanceof WorkItemError) return undefined;
    throw error;
  }
}

const nameOf = (agent: Agent) =>
  [agent.model, "effort" in agent && agent.effort].filter(Boolean).join(" ");

function sideOf(tries: Try[]): Side {
  const known = tries.flatMap(({ usd, solved }) => (usd === null ? [] : [{ usd, solved }]));
  const usd = known.reduce((sum, one) => sum + one.usd, 0);
  return {
    count: known.length,
    solved: known.filter(({ solved }) => solved).length,
    mean: known.length > 0 ? usd / known.length : 0,
  };
}

/** For a person, without any text of a story. */
export function replayText({ stories, left, forgedev, file }: Replay): string {
  const lines = stories.map(({ story, chosen, ran, result }) => {
    const cost = result?.usd == null ? "cost not known" : `$${result.usd.toFixed(2)}`;
    const went = result
      ? `${cost}, ${result.solved ? "solved" : "not solved"} in the first round`
      : `not known, because it ran with ${ran}`;
    return `${story}  ${chosen}: ${went}`;
  });
  const others = stories.filter(({ same }) => !same).length;
  return [
    ...(lines.length > 0
      ? ["What ForgeDev takes for each story, and how that went:", ...lines, ""]
      : []),
    `${stories.length} finished stories replayed. ForgeDev takes the setup of forge.yml for ${stories.length - others}, and another one for ${others}.`,
    ...(left > 0
      ? [`${left} more say too little: their text, their start or who did the work is missing.`]
      : []),
    "",
    verdict(forgedev, file),
  ].join("\n");
}

/** If it saved money, or what is missing to say it. */
export function verdict(forgedev: Side, file: Side): string {
  const missing = [
    [forgedev, "the setup of ForgeDev"],
    [file, "the one of forge.yml"],
  ] as const;
  const few = missing.flatMap(([{ count }, name]) =>
    count < ENOUGH_TO_LEARN ? [`${ENOUGH_TO_LEARN - count} more with ${name}`] : [],
  );
  if (few.length > 0) {
    return `No verdict yet. Only stories count where the two setups differ and the cost is known, and it needs ${ENOUGH_TO_LEARN} of each. Missing: ${few.join(" and ")}.`;
  }
  const say = ({ count, solved, mean }: Side) =>
    `about $${mean.toFixed(2)} each, ${solved} of ${count} solved in the first round`;
  const cheaper = forgedev.mean < file.mean;
  const asGood = forgedev.solved / forgedev.count >= file.solved / file.count;
  const result = cheaper
    ? asGood
      ? "ForgeDev saved money, and solved as many"
      : "ForgeDev was cheaper, but solved fewer"
    : "ForgeDev did not save money";
  return `${result}. With its setup: ${say(forgedev)}. With the one of forge.yml: ${say(file)}. These are different stories, so small differences say little.`;
}
