import { z } from "zod";
import { isListOld, MODELS_CHECKED } from "../core/agent-guide.js";
import { ConfigError } from "../core/config.js";
import { triesOf } from "../core/experience.js";
import { ExplainedError } from "../core/failure.js";
import type { PastStory } from "../core/history.js";
import { INIT_PATHS } from "../core/init.js";
import { adviseModels, type ModelAdvice } from "../core/model-advice.js";
import type { Api } from "./api.js";
import { readHistory } from "./history.js";
import { readConfig } from "./setup.js";

/** As long as ForgeDev looks back. */
const LEARN_MS = 90 * 24 * 60 * 60 * 1_000;

export type AdviceOnModels = {
  cards: ModelAdvice[];
  /** The repos whose `forge.yml` could not be read. */
  problems: { repo: string; error: string }[];
  /** The day on which a person checked the models that Forge knows, when that is long ago. */
  oldList?: string;
};

/** Learns from all repos of a group, and gives advice for the ones that a person looks at. */
export async function readModelAdvice(
  api: Api,
  { group, shown }: { group: string[]; shown: string[] },
  now: number,
): Promise<AdviceOnModels> {
  const since = new Date(now - LEARN_MS);
  const histories = Promise.all(
    group.map(async (repo): Promise<[string, PastStory[]]> => {
      try {
        return [repo, (await readHistory(api, repo, since)).stories];
      } catch (error) {
        // Insights reads the same, and says what is wrong.
        if (error instanceof ExplainedError) return [repo, []];
        throw error;
      }
    }),
  );
  const [all, configs] = await Promise.all([
    histories,
    Promise.all(shown.map((repo) => configOf(api, repo))),
  ]);
  const tries = triesOf(all.flatMap(([, stories]) => stories));
  const storiesOf = new Map(all.map(([repo, stories]) => [repo.toLowerCase(), stories]));
  return {
    ...(isListOld(now) && { oldList: MODELS_CHECKED }),
    cards: configs.flatMap((one) => {
      if (one.error !== undefined) return [];
      const stories = storiesOf.get(one.repo.toLowerCase()) ?? [];
      return adviseModels({ ...one, tries, stories, now });
    }),
    problems: configs.flatMap((one) =>
      one.error === undefined ? [] : [{ repo: one.repo, error: one.error }],
    ),
  };
}

const commitsSchema = z.array(
  z.object({ commit: z.object({ committer: z.object({ date: z.iso.datetime() }) }) }),
);

async function configOf(api: Api, repo: string) {
  try {
    const { base, config } = await readConfig(api, repo);
    const query = `path=${INIT_PATHS.config}&sha=${base.sha}&per_page=1`;
    // Without a date there is no advice about unused models, and the rest still counts.
    const [last] = await api
      .get(`repos/${repo}/commits?${query}`, commitsSchema)
      .catch((error: unknown) => {
        if (error instanceof ExplainedError) return [];
        throw error;
      });
    return { repo, config, changedAt: last && Date.parse(last.commit.committer.date) };
  } catch (error) {
    if (error instanceof ExplainedError || error instanceof ConfigError) {
      return { repo, error: error.message };
    }
    throw error;
  }
}
