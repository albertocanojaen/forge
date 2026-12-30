import { parseArgs } from "node:util";
import { ExplainedError } from "./core/failure.js";
import { replayText } from "./core/replay.js";
import type { Api } from "./github/api.js";
import { readReplay } from "./github/replay.js";
import { repoName } from "./server/repo-list.js";

export type ReplayOptions = {
  args: string[];
  api: Api;
  log: (line: string) => void;
  now?: () => number;
};

const DAY_MS = 24 * 60 * 60 * 1_000;
const MAX_DAYS = 365;

/** `forge replay`: what the choices of ForgeDev had cost on old stories. It only reads. */
export async function replayStories({ args, api, log, now = Date.now }: ReplayOptions) {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { days: { type: "string", default: "90" } },
      allowPositionals: true,
    });
    const days = Number(values.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      throw new ExplainedError(`"--days" must be a whole number from 1 to ${MAX_DAYS}.`);
    }
    const repos = positionals.map((name) => {
      const repo = repoName.safeParse(name);
      if (repo.success) return repo.data;
      throw new ExplainedError(`${JSON.stringify(name)} is not the name of a repo.`);
    });
    if (repos.length === 0) throw new ExplainedError("There is no repo to read.");
    const since = new Date(now() - days * DAY_MS);
    const found = await readReplay(api, repos, since);
    log(
      `The last ${days} days of ${repos.join(", ")}, with the forge.yml and the text of the issues as they are today. No agent runs, so this costs nothing.\n`,
    );
    log(replayText(found));
    if (!found.complete) {
      log("\nGitHub had more than Forge read, so some stories or costs can be missing.");
    }
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(
      `Error: ${reason}\nRun "forge replay OWNER/REPO", with more repos or "--days 30" if you want.`,
    );
    return 1;
  }
}
