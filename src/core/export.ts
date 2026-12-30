import { z } from "zod";
import { runCostSchema } from "./cost.js";
import { ExplainedError } from "./failure.js";
import type { CountedStory } from "./insights.js";
import { KINDS } from "./kind.js";
import { recordSchema } from "./run-record.js";

/** Goes up when an older Forge would read the file wrongly. */
const VERSION = 1;

const states = z.enum(["waiting", "running", "stopped", "check", "review", "merged", "closed"]);
const time = z.iso.datetime();
/** Strict in each part, so that nothing else gets in, and nothing is left out in silence. */
const exportSchema = z.strictObject({
  version: z.literal(VERSION),
  from: time,
  to: time,
  /** `false` when GitHub had more than Forge read, so sums are too low. */
  complete: z.boolean(),
  repos: z.array(z.string().regex(/^[\w.-]{1,100}\/[\w.-]{1,100}$/)).min(1),
  stories: z.array(
    z.strictObject({
      repo: z.int().nonnegative(),
      kind: z.enum([...KINDS, "unknown"]),
      state: states,
      costs: z.array(runCostSchema),
      records: z.array(recordSchema),
    }),
  ),
});
export type Exported = z.infer<typeof exportSchema>;

type Period = Pick<Exported, "from" | "to" | "complete" | "repos">;

/** The numbers of stories, without a title, a number, a name of a person or any other text. */
export function writeExport(
  { from, to, complete, repos }: Period,
  stories: (CountedStory & { repo: string })[],
): string {
  const file: Exported = {
    ...{ version: VERSION, from, to, complete, repos },
    // Field by field, because a story of GitHub has much more.
    // Those without Forge have no numbers, and an older Forge would take their cost for 0.
    stories: stories
      .filter(({ outside }) => !outside)
      .map(({ repo, kind, state, costs, records }) => ({
        ...{ repo: repos.indexOf(repo), kind, state, costs, records },
      })),
  };
  return `${JSON.stringify(exportSchema.parse(file), null, 1)}\n`;
}

/** Reads a file of `writeExport`, which can come from somebody else. */
export function readExport(text: string): Exported {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new ExplainedError("This file is not JSON. Make it again with `forge export`.");
  }
  const version = z.looseObject({ version: z.int() }).safeParse(file).data?.version;
  if (version === undefined) {
    throw new ExplainedError(
      "This file has no version, so it is not from `forge export`. Choose another one.",
    );
  }
  if (version > VERSION) {
    throw new ExplainedError(
      `This file has version ${version}, and this Forge knows only version ${VERSION}. Update Forge and try again.`,
    );
  }
  const { data, error } = exportSchema.safeParse(file);
  const last = data && Math.max(-1, ...data.stories.map(({ repo }) => repo));
  if (data && last !== undefined && last < data.repos.length) return data;
  const [issue] = error?.issues ?? [];
  // The path has only names of the format and numbers. A name that is not known stays out of it.
  const place = issue ? issue.path.join(".") || "the top" : "stories";
  const what =
    issue?.code === "unrecognized_keys"
      ? "a field that Forge does not know"
      : "a value that is not right";
  throw new ExplainedError(
    `This file has ${what}, at ${place}. Make it again with \`forge export\`, or update Forge if a newer one made it.`,
  );
}
