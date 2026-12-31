import { ExplainedError } from "../core/failure.js";
import {
  type AgentSetup,
  CHOICE_FILE,
  type Choice,
  checked,
  type Environment,
  FORMATTER_FILES,
  findEnvironments,
  HARNESS_SOURCE,
  type HarnessChange,
  type HarnessIndex,
  hasLevels,
  INDEX_FILE,
  isNewest,
  LEVELS,
  type Level,
  LOCK_FILE,
  parseChoice,
  parseIndex,
  parseLock,
  planHarness,
  sourcesOf,
  todoOf,
  writeHarness,
} from "../core/harness.js";
import {
  type HarnessTemplate,
  type OwnTemplate,
  ownTemplates,
  readyTemplates,
} from "../core/harness-templates.js";
import { fitOf, type PackageFit, usedPackages } from "../core/packages.js";
import { type Api, NoAccessError } from "./api.js";
import { type Base, listFolder, openPull, readBase, readText, readTexts } from "./repo-files.js";
import { packagesAt, readSettings } from "./setup.js";

/** A catalog at one commit. The commit is empty for a folder. */
export type HarnessCatalog = {
  commit: string;
  index: HarnessIndex;
  read: (paths: string[]) => Promise<(string | undefined)[]>;
};

/** The catalog in a repo on GitHub, at its newest commit when none is named. */
export async function openCatalog(
  api: Api,
  repo: string,
  commit?: string,
): Promise<HarnessCatalog> {
  try {
    const sha = commit || (await readBase(api, repo)).sha;
    const read = (paths: string[]) => readTexts(api, repo, sha, paths);
    return { commit: sha, read, index: indexOf(repo, (await read([INDEX_FILE]))[0]) };
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error;
    throw new ExplainedError(
      `Forge cannot read the harness in ${repo}. ${error.message} "forge harness --from OWNER/NAME" uses another one.`,
    );
  }
}

export function indexOf(place: string, text: string | undefined): HarnessIndex {
  if (text !== undefined) return parseIndex(text);
  throw new ExplainedError(
    `${place} has no ${INDEX_FILE}, so it is not a harness. Run "pnpm build" there, or choose another one.`,
  );
}

/** The files for a choice, and each is the one that the index names. */
export async function fetchFiles({ index, read }: HarnessCatalog, choice: Choice) {
  const files = sourcesOf(index, choice);
  const texts = await read(files.map(({ source }) => `built/${source}`));
  return files.map((file, i) => ({ ...file, content: checked(file, texts[i]) }));
}

export type HarnessState = {
  /** The branch where the work happens. */
  base: Base;
  source: string;
  /** The newest version of the catalog. */
  commit: string;
  version: string;
  /** What the repo has. */
  installed?: { version: string; choice: Choice; newest: boolean } | undefined;
  /** The programs that the repo seems to be for. */
  found: Environment[];
  /** What the agents can cost. Empty when the catalog has no levels. */
  levels: { id: Level; name: string; about: string }[];
  bundles: (Pick<
    HarnessIndex["bundles"][number],
    "id" | "step" | "description" | "conflicts" | "mcps"
  > & {
    agents: Partial<Record<Environment, AgentSetup[]>>;
    /** It is for some packages, and not for a step of the work. */
    stack: boolean;
    /** The package of this repo that it is for, and the folder that names it. */
    fits?: PackageFit | undefined;
  })[];
  /** What a person can choose in one click. */
  templates: HarnessTemplate[];
};

const isFolder = (source: string) => /^\.{0,2}\//.test(source);

async function readInstalled(api: Api, repo: string, base: Base) {
  const [choice, lock] = await readTexts(api, repo, base.sha, [CHOICE_FILE, LOCK_FILE]);
  return {
    choice: choice === undefined ? undefined : parseChoice(choice),
    lock: lock === undefined ? undefined : parseLock(lock),
  };
}

/** Only for advice, so a repo that cannot be read this way gets none. */
async function readUsed(api: Api, repo: string, sha: string): Promise<Map<string, string>> {
  try {
    const [packageJson = "{}", inside] = await Promise.all([
      readText(api, repo, sha, "package.json"),
      packagesAt(api, repo, sha),
    ]);
    return usedPackages([{ folder: "", packageJson }, ...inside]);
  } catch (error) {
    if (error instanceof ExplainedError) return new Map();
    throw error;
  }
}

/** What a repo has of the harness, and what it can have. */
export async function readHarness(
  api: Api,
  repo: string,
  from?: string,
  /** The templates that a person saved on this computer. */
  saved: OwnTemplate[] = [],
): Promise<HarnessState> {
  const { base } = await readSettings(api, repo);
  const [{ choice, lock }, root, github, code, used] = await Promise.all([
    readInstalled(api, repo, base),
    listFolder(api, repo, base.sha),
    listFolder(api, repo, base.sha, ".github"),
    listFolder(api, repo, base.sha, ".vscode"),
    readUsed(api, repo, base.sha),
  ]);
  const source = from ?? choice?.source ?? HARNESS_SOURCE;
  if (isFolder(source)) {
    throw new ExplainedError(
      `This repo takes the harness from the folder ${source}, which this page cannot read. Use \`forge harness\` in a terminal.`,
    );
  }
  const { commit, index } = await openCatalog(api, source);
  const paths = [
    ...root.map(({ path }) => path),
    ...github.map(({ path }) => `.github/${path}`),
    ...code.map(({ path }) => `.vscode/${path}`),
  ];
  return {
    ...{ base, source, commit, version: index.version },
    installed: choice && {
      ...{ choice, version: lock?.version ?? "" },
      newest: isNewest({ choice, lock }, { source, version: index.version }),
    },
    found: findEnvironments((path) => paths.includes(path)),
    levels: hasLevels(index)
      ? (Object.keys(LEVELS) as Level[]).map((id) => ({ id, ...LEVELS[id] }))
      : [],
    bundles: index.bundles.map(({ packages, environments, ...bundle }) => ({
      ...{ id: bundle.id, step: bundle.step, description: bundle.description },
      ...{ conflicts: bundle.conflicts, mcps: bundle.mcps },
      stack: packages.length > 0,
      fits: fitOf(packages, used),
      agents: Object.fromEntries(
        Object.entries(environments).map(([name, { agents }]) => [name, agents]),
      ),
    })),
    templates: [...readyTemplates(index), ...ownTemplates(index, source, saved)],
  };
}

/** The versions, when the repo has bundles and there are newer ones. */
export async function findUpdate(
  api: Api,
  repo: string,
): Promise<{ has: string; version: string } | undefined> {
  const { base } = await readSettings(api, repo);
  const { choice, lock } = await readInstalled(api, repo, base);
  // A folder is on the computer of somebody, so this cannot read it.
  if (!choice || isFolder(choice.source)) return undefined;
  const { index } = await openCatalog(api, choice.source);
  const { version } = index;
  if (isNewest({ choice, lock }, { source: choice.source, version })) return undefined;
  return { has: lock?.version ?? "", version };
}

/** What a person chose, and the commits that they saw. */
export type HarnessWish = { base: Base; commit: string; choice: Choice };
export type HarnessPreview = { changes: HarnessChange[]; todo: string[] };

async function planFor(api: Api, repo: string, { base, commit, choice }: HarnessWish) {
  const catalog = await openCatalog(api, choice.source, commit);
  const [files, { lock }] = await Promise.all([
    fetchFiles(catalog, choice),
    readInstalled(api, repo, base),
  ]);
  const all = [...files, ...(lock?.files ?? [])].map(({ path }) => path);
  const paths = [...new Set([...all, CHOICE_FILE, LOCK_FILE, ...FORMATTER_FILES])];
  const texts = await readTexts(api, repo, base.sha, paths);
  const now = new Map(paths.map((path, i) => [path, texts[i]]));
  const readFile = (path: string) => now.get(path);
  const { version } = catalog.index;
  const plan = planHarness({ files, choice, commit, version, lock, readFile });
  return { plan, readFile, version, todo: todoOf(catalog.index, choice, readFile) };
}

/** Shows each file before anything changes. */
export async function previewHarness(
  api: Api,
  repo: string,
  wish: HarnessWish,
): Promise<HarnessPreview> {
  const { plan, todo } = await planFor(api, repo, wish);
  return { changes: plan.steps.map(({ piece: _, ...change }) => change), todo };
}

/** Opens the PR, made again from the commits that the person saw. */
export async function openHarness(
  api: Api,
  repo: string,
  { replace, ...wish }: HarnessWish & { replace: string[] },
) {
  const { base, choice } = wish;
  const { plan, readFile, version, todo } = await planFor(api, repo, wish);
  const files = writeHarness(plan, { choice, replace, readFile });
  if (files.size === 0) {
    throw new ExplainedError("The repo has all of this already. Choose something else first.");
  }
  const names = Object.keys(choice.bundles);
  const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");
  const mine = plan.steps.filter(
    ({ name, state }) => state === "kept" || (state === "yours" && !replace.includes(name)),
  );
  const parts = [
    "Made with the local page of Forge.",
    names.length > 0
      ? `Bundles of version ${version} of \`${choice.source}\`:\n\n${list(names)}`
      : "It removes all bundles.",
    ...(mine.length > 0
      ? [`These stay as you wrote them:\n\n${list(mine.map(({ name }) => `\`${name}\``))}`]
      : []),
    ...(todo.length > 0 ? [`After the merge:\n\n${list(todo)}`] : []),
  ];
  return openPull(api, repo, {
    base,
    files: [...files].map(([path, content]) => ({ path, content })),
    name: "harness",
    title: names.length > 0 ? "Change what the agents get from the harness" : "Remove the harness",
    body: parts.join("\n\n"),
  });
}
