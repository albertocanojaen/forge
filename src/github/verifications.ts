import { z } from "zod";
import { VERIFY_WORKFLOW } from "../core/init.js";
import { type Api, NoAccessError } from "./api.js";

export const VERIFY_FILE = VERIFY_WORKFLOW.slice(VERIFY_WORKFLOW.lastIndexOf("/") + 1);

const runsSchema = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.int().positive(),
      html_url: z.url(),
      display_title: z.string(),
      head_branch: z.string().nullable(),
      status: z.string().nullable(),
      conclusion: z.string().nullable(),
    }),
  ),
});
export type VerificationState = "passed" | "failed" | "running";
export type Verification = {
  run: number;
  url: string;
  /** What the workflow names its run: the pull request and the commit. */
  title: string;
  /** Everything that ended without a success is "failed", also a cancelled one. */
  state: VerificationState;
};

/**
 * The newest runs of the workflow that only verifies, the newest first. Only those of the default
 * branch count, because another branch can have another version of the workflow.
 */
export async function readVerifications(api: Api, repo: string): Promise<Verification[]> {
  const schema = z.object({ default_branch: z.string().min(1) });
  const { default_branch: branch } = await api.get(`repos/${repo}`, schema);
  const query = `event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=100`;
  const path = `repos/${repo}/actions/workflows/${VERIFY_FILE}/runs?${query}`;
  try {
    return (await api.get(path, runsSchema)).workflow_runs
      .filter(({ head_branch }) => head_branch === branch)
      .map(({ id, html_url: url, display_title: title, status, conclusion }) => ({
        ...{ run: id, url, title },
        state: status !== "completed" ? "running" : conclusion === "success" ? "passed" : "failed",
      }));
  } catch (error) {
    // GitHub does not know the workflow yet.
    if (error instanceof NoAccessError && error.status === 404) return [];
    throw error;
  }
}

/** `admit` stops a run whose commit is not the one of the pull request, so the title can be trusted. */
export const isFor = ({ title }: Verification, pull: number, commit: string): boolean =>
  title === `Forge verify #${pull} ${commit}`;
