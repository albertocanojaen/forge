import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { type Choice, followUps, ideaOf, movedText, type NewStory } from "../core/follow-up.js";
import type { Story } from "../core/stories.js";
import type { Api } from "./api.js";
import { judge } from "./starter.js";

const issueSchema = z.object({
  state: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  pull_request: z.unknown().optional(),
});
const madeSchema = z.object({ number: z.int().positive(), html_url: z.url() });
export type MadeStory = { number: number; url: string };

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The new stories for what is open in `story`. Only reads. */
export async function draftFollowUps(
  api: Api,
  repo: string,
  story: Story,
  choices: Choice[],
): Promise<NewStory[]> {
  const { number, pull, proof, moved = [] } = story;
  if (!pull || !proof) {
    throw new ExplainedError(`#${number} has no pull request with a proof. Wait for its run.`);
  }
  const issue = await api.get(`repos/${repo}/issues/${number}`, issueSchema);
  const { criteria } = judge(issue.title, issue.body ?? "");
  for (const { id } of choices) {
    const already = moved.find((one) => one.id === id);
    if (already) throw new ExplainedError(`${id} moved to #${already.to} before. Reload the page.`);
    const seen = proof.criteria.find((one) => one.id === id && one.status !== "proven");
    if (!seen) throw new ExplainedError(`${id} is not open any more. Reload the page.`);
    const now = criteria.find((one) => one.id === id);
    // The comment of Forge can cut a long text.
    if (!now || !flat(now.text).startsWith(flat(seen.text.replace(/…$/, "")))) {
      throw new ExplainedError(
        `${id} has other words in #${number} than in its proof, so nobody tested it like this. Start a new run, or write the new story by hand.`,
      );
    }
  }
  if (new Set(choices.map(({ id }) => id)).size < choices.length) {
    throw new ExplainedError("A criterion is there twice. Reload the page and choose again.");
  }
  for (const { id, kind, after } of choices) {
    if (kind !== "waits") continue;
    if (!after || after === number) {
      throw new ExplainedError(`Write the number of the issue that ${id} waits for.`);
    }
    const other = await api.get(`repos/${repo}/issues/${after}`, issueSchema);
    if (other.pull_request || other.state !== "open") {
      throw new ExplainedError(
        `#${after} is not an open issue, so ${id} cannot wait for it. Choose another number or kind.`,
      );
    }
  }
  const from = { number, title: issue.title, pull: pull.number, merged: pull.state === "MERGED" };
  return followUps({ ...from, criteria }, choices);
}

/** Creates them, and says on the pull request where each criterion went. No run starts. */
export async function createFollowUps(
  api: Api,
  repo: string,
  story: Story,
  choices: Choice[],
): Promise<MadeStory[]> {
  const drafts = await draftFollowUps(api, repo, story, choices);
  const made: MadeStory[] = [];
  for (const { title, text, ids } of drafts) {
    try {
      const input = { title, body: text };
      const { number, html_url: url } = await api.post(`repos/${repo}/issues`, madeSchema, input);
      made.push({ number, url });
      const body = movedText(ids, number);
      await api.post(`repos/${repo}/issues/${story.pull?.number}/comments`, z.unknown(), { body });
    } catch (error) {
      if (!(error instanceof ExplainedError) || made.length === 0) throw error;
      const list = made.map(({ number }) => `#${number}`).join(", ");
      throw new ExplainedError(
        `${list} is created, but then something went wrong, so look at it before you try again. ${error.message}`,
      );
    }
  }
  return made;
}

/** Keeps an idea for later. It has no criteria, so no run can start from it. */
export async function createIdea(
  api: Api,
  repo: string,
  story: Pick<Story, "number">,
  text: string,
): Promise<MadeStory> {
  const { number, html_url: url } = await api.post(
    `repos/${repo}/issues`,
    madeSchema,
    ideaOf(story, text),
  );
  return { number, url };
}
