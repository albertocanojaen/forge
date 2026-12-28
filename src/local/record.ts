import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Execution, storyDigest } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import type { Workspace } from "./workspace.js";

const STORY = "work-item.json";

/** In one step, so a stop never leaves half of a file. */
export function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.new`, text, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

export const saveStory = ({ results }: Workspace, workItem: WorkItem) =>
  writeWhole(join(results, STORY), JSON.stringify(workItem));

/** The story of an attempt, exactly as the agent got it. */
export function readStory({ results }: Workspace, execution: Execution): WorkItem {
  try {
    const story = workItemSchema.parse(JSON.parse(readFileSync(join(results, STORY), "utf8")));
    if (storyDigest(story) === execution.digest) return story;
  } catch {
    // The same as another story.
  }
  throw new ExplainedError(
    "The story of this run is missing, or is not the one that the agent got. Start the story again.",
  );
}
