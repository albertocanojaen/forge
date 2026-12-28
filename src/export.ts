import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { readExport, writeExport } from "./core/export.js";
import { ExplainedError } from "./core/failure.js";
import type { Api } from "./github/api.js";
import { type Insights, insightsOf, readPast } from "./github/insights.js";
import { repoName } from "./server/repo-list.js";

export type ExportOptions = {
  args: string[];
  folder: string;
  api: Api;
  log: (line: string) => void;
  now?: () => number;
};

const DAY_MS = 24 * 60 * 60 * 1_000;
const MAX_DAYS = 365;

/** `forge export`: the numbers of Insights in a file, or what such a file says. It sends nothing. */
export async function exportNumbers({ args, folder, api, log, now = Date.now }: ExportOptions) {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: {
        days: { type: "string", default: "30" },
        out: { type: "string", default: "forge-numbers.json" },
        read: { type: "string" },
      },
      allowPositionals: true,
    });
    if (values.read !== undefined) {
      const { from, to, complete, repos, stories } = readExport(open(resolve(folder, values.read)));
      log(`${repos.join(", ")}, from ${from.slice(0, 10)} to ${to.slice(0, 10)}\n`);
      log(textOf(insightsOf(stories, complete)));
      return 0;
    }
    const days = Number(values.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      throw new ExplainedError(`"--days" must be a whole number from 1 to ${MAX_DAYS}.`);
    }
    const names = positionals.map((name) => {
      const repo = repoName.safeParse(name);
      if (repo.success) return repo.data;
      throw new ExplainedError(`${JSON.stringify(name)} is not the name of a repo.`);
    });
    // Twice the same repo would count its stories twice.
    const lower = names.map((name) => name.toLowerCase());
    const repos = names.filter((_, i) => lower.indexOf(lower[i] ?? "") === i);
    if (repos.length === 0) throw new ExplainedError("There is no repo to read.");
    const to = now();
    const { stories, complete, problems } = await readPast(api, repos, days, to);
    // Others would not see that a repo is missing in the sums.
    const [problem] = problems;
    if (problem) throw new ExplainedError(`${problem.repo}: ${problem.error}`);
    const period = {
      ...{ from: new Date(to - days * DAY_MS).toISOString(), to: new Date(to).toISOString() },
      ...{ complete, repos },
    };
    const path = resolve(folder, values.out);
    save(path, writeExport(period, stories));
    log(textOf(insightsOf(stories, complete)));
    log(
      `\nThe numbers are in ${path}. The file has the names of the repos and models, and no title, person, comment or code. Forge sent it nowhere.`,
    );
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(
      `Error: ${reason}\nRun "forge export OWNER/REPO", with more repos, "--days 90" or "--out FILE" if you want, or "forge export --read FILE".`,
    );
    return 1;
  }
}

function open(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ExplainedError(`Forge cannot read ${path}. Check the name of the file.`);
  }
}

function save(path: string, text: string) {
  try {
    // Never over a file that is there.
    writeFileSync(path, text, { flag: "wx" });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new ExplainedError(`${path} is there already. Choose another name with "--out FILE".`);
    }
    throw new ExplainedError(`Forge cannot write ${path}. Choose another place with "--out FILE".`);
  }
}

/** The same numbers as on the page Insights. */
function textOf({ all, kinds, models, complete }: Insights): string {
  const line = ({ merged, finished, costOfMerged, firstRound }: Insights["all"]) =>
    [
      `${merged} merged of ${finished} finished`,
      costOfMerged ? `${costOfMerged.text} for one merged story` : "no cost for one merged story",
      firstRound
        ? `${Math.round((firstRound.proven / firstRound.of) * 100)}% proven in the first round`
        : "too few for the first round",
    ].join(", ");
  const group = (title: string, groups: Insights["kinds"]) =>
    groups.length > 0 ? ["", title, ...groups.map((one) => `  ${one.name}: ${line(one)}`)] : [];
  return [
    `All: ${line(all)}`,
    `All runs together cost ${all.cost.text}.`,
    ...group("By kind of work", kinds),
    ...group("By model", models),
    ...(complete ? [] : ["", "GitHub had more than Forge read, so these numbers are too low."]),
  ].join("\n");
}
