import { z } from "zod";
import { type RunStep, stepsOf } from "../core/run-steps.js";
import type { Api } from "./api.js";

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
