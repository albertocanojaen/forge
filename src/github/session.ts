import { z } from "zod";
import type { Config } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import { addMessage, MAX_MESSAGE, type Message, messagesIn } from "../core/messages.js";
import { type RunStep, stepsOf } from "../core/run-steps.js";
import { correctCriteria, type WorkItem, WorkItemError } from "../core/work-item.js";
import type { Api } from "./api.js";
import { readIssue } from "./refine.js";
import { digestOf, judge, type RunLimit, readRun } from "./starter.js";
import { limitOf, repoSetup } from "./suggest.js";

const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.url().nullable(),
      started_at: z.string().nullable(),
      completed_at: z.string().nullable(),
    }),
  ),
});

/** The jobs of the newest attempt of a run. */
export async function readSteps(
  api: Api,
  repo: string,
  run: number,
  now = Date.now(),
): Promise<RunStep[]> {
  const path = `repos/${repo}/actions/runs/${run}/jobs?filter=latest&per_page=100`;
  return stepsOf((await api.get(path, jobsSchema)).jobs, now);
}

const MOST_FILES = 100;
const filesSchema = z.array(
  z.object({
    filename: z.string(),
    status: z.string(),
    additions: z.int(),
    deletions: z.int(),
    /** Not there for a picture or a very large file. */
    patch: z.string().optional(),
  }),
);
export type ChangedFile = {
  path: string;
  status: string;
  added: number;
  removed: number;
  diff?: string | undefined;
};
/** `more` when the pull request has files that are not in the list. */
export type Changed = { files: ChangedFile[]; more: boolean };

export async function readChanged(api: Api, repo: string, pull: number): Promise<Changed> {
  const files = await api.get(
    `repos/${repo}/pulls/${pull}/files?per_page=${MOST_FILES}`,
    filesSchema,
  );
  return {
    files: files.map(({ filename, status, additions, deletions, patch }) => ({
      ...{ path: filename, status, added: additions, removed: deletions, diff: patch },
    })),
    more: files.length === MOST_FILES,
  };
}

export type Chat = {
  messages: Message[];
  /** Empty when a run could not read them. */
  criteria: WorkItem["criteria"];
  /** Names the text of the story that a person saw. */
  digest: string;
  /** How many characters a message can have. */
  most: number;
  /** Who can do one more run, and what it may cost. The default agent is first. */
  agents: { agent: Config["agent"]; limit: RunLimit }[];
};

/** What people wrote to the agent of an open story. */
export async function readChat(api: Api, repo: string, number: number): Promise<Chat> {
  const [{ title, body }, agents] = await Promise.all([
    readIssue(api, repo, number),
    readRun(api, repo).then(
      ({ config }) => [
        { agent: config.agent, limit: limitOf(config) },
        ...repoSetup(config, true).others,
      ],
      // A start says what is wrong.
      () => [],
    ),
  ]);
  const digest = digestOf(title, body);
  const { criteria } = judge(title, body);
  return { messages: messagesIn(body), criteria, digest, most: MAX_MESSAGE, agents };
}

/**
 * Corrects criteria of the story, adds a message to it, or both. Gives the digest of the new text,
 * which the next run reads.
 */
export async function writeMessage(
  api: Api,
  repo: string,
  number: number,
  {
    text,
    criteria = {},
    digest,
  }: { text: string; criteria?: Record<string, string>; digest: string },
  now = new Date(),
): Promise<string> {
  const old = await readIssue(api, repo, number);
  if (digestOf(old.title, old.body) !== digest) {
    throw new ExplainedError(
      "The story changed after you opened it, so nothing was sent. Read it again and send your message once more.",
    );
  }
  const { title } = old;
  let { body } = old;
  try {
    if (Object.keys(criteria).length > 0) body = correctCriteria(old, criteria);
    if (text) body = addMessage({ title, body }, text, now);
  } catch (error) {
    if (error instanceof WorkItemError) throw new ExplainedError(error.message);
    throw error;
  }
  await api.patch(`repos/${repo}/issues/${number}`, z.unknown(), { body });
  return digestOf(title, body);
}
