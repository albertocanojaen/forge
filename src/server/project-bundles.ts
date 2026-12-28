import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ExplainedError } from "../core/failure.js";
import {
  type Choice,
  findEnvironments,
  HARNESS_SOURCE,
  type HarnessIndex,
  planHarness,
  writeHarness,
} from "../core/harness.js";
import { fitOf, type PackageFit, usedPackages } from "../core/packages.js";
import type { Files } from "../core/template.js";
import type { Api } from "../github/api.js";
import { fetchFiles, openCatalog } from "../github/harness.js";
import { readUntrustedFile } from "../report/untrusted-file.js";

export type SuggestedBundle = Pick<
  HarnessIndex["bundles"][number],
  "id" | "step" | "description"
> & { fits: PackageFit };
/** What a person chose for each repo of a plan, at the commit of the catalog that they saw. */
export type BundleChoice = { commit: string; repos: Record<string, string[]> };

/**
 * The bundles for the packages of each repo. They are only from the catalog of Forge, whatever a
 * template says. Without the catalog there are none, because a project works without them.
 */
export async function suggestBundles(
  api: Api,
  repos: { name: string; files: () => Files }[],
): Promise<{ commit: string; of: Map<string, SuggestedBundle[]> } | undefined> {
  try {
    const { commit, index } = await openCatalog(api, HARNESS_SOURCE);
    const of = new Map(repos.map(({ name, files }) => [name, fitting(index, files())]));
    return { commit, of };
  } catch (error) {
    if (error instanceof ExplainedError) return undefined;
    throw error;
  }
}

function fitting({ bundles }: HarnessIndex, files: Files): SuggestedBundle[] {
  const used = usedPackages(
    [...files]
      .filter(([path]) => /(^|\/)package\.json$/.test(path))
      .map(([path, content]) => ({
        folder: path.split("/").slice(0, -1).join("/"),
        packageJson: content.toString("utf8"),
      })),
  );
  const found: SuggestedBundle[] = [];
  for (const { id, step, description, packages, conflicts } of bundles) {
    const fits = fitOf(packages, used);
    if (fits && !found.some((one) => conflicts.includes(one.id)))
      found.push({ id, step, description, fits });
  }
  return found;
}

/** Puts the files of the chosen bundles in a new project, as `forge harness` does it. */
export async function addBundles(api: Api, folder: string, commit: string, ids: string[]) {
  const catalog = await openCatalog(api, HARNESS_SOURCE, commit);
  const found = findEnvironments((path) => existsSync(join(folder, path)));
  const choice: Choice = {
    source: HARNESS_SOURCE,
    environments: found.length > 0 ? found : ["claude-code"],
    // The plan has chosen the MCP servers already, and each one is there once.
    bundles: Object.fromEntries(ids.map((id) => [id, { mcps: [] }])),
  };
  const readFile = (path: string) => readUntrustedFile(folder, path, 1_000_000);
  const plan = planHarness({
    files: await fetchFiles(catalog, choice),
    ...{ choice, commit, version: catalog.index.version, lock: undefined, readFile },
  });
  // A file of the template with the same path stays.
  for (const [path, content] of writeHarness(plan, { choice, replace: [], readFile })) {
    if (content === null) continue;
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
}
