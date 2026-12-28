import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  advance,
  type Execution,
  type ExecutionState,
  parseExecution,
  storyDigest,
} from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import type { Workspace } from "./workspace.js";

const EXECUTION = "execution.json";
const STORY = "work-item.json";

/** In one step, so a stop never leaves half of a file. */
export function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.new`, text, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

/** Keeps the record of an attempt on the disk, one step after the other. */
export function createRecorder(workspace: Workspace, start: Execution, now: () => number) {
  let execution = start;
  return {
    get: () => execution,
    enter(to: ExecutionState): Execution {
      const id = `${execution.attempt}.${execution.events.length}.${to}`;
      execution = advance(execution, { id, to, at: new Date(now()).toISOString() });
      writeWhole(join(workspace.results, EXECUTION), `${JSON.stringify(execution, null, 2)}\n`);
      return execution;
    },
  };
}

export function readExecution({ results }: Pick<Workspace, "results">): Execution {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(results, EXECUTION), "utf8"));
  } catch {
    throw new ExplainedError("There is no record of this run on this computer.");
  }
  return parseExecution(value);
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
