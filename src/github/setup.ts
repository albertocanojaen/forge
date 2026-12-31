import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { AGENT_GUIDE, type AgentGuide, MODELS_CHECKED } from "../core/agent-guide.js";
import { type Config, parseConfig, RUNTIMES } from "../core/config.js";
import { type EditableConfig, editConfig, editModel, NO_FORGEDEV } from "../core/edit-config.js";
import { ExplainedError } from "../core/failure.js";
import { INIT_PATHS, lineDiff, planInit, RESTRICTIONS_WORKFLOW } from "../core/init.js";
import { type ModelAdvice, setupOf } from "../core/model-advice.js";
import { findPackages, type PackageFacts, type PackageReader } from "../core/packages.js";
import { type Api, NoAccessError } from "./api.js";
import { forgeSource } from "./checks.js";
import {
  type Base,
  defaultBranch,
  listFolder,
  openPull,
  readBase,
  readText,
} from "./repo-files.js";
import { knowsForgeDev, knowsOtherAgents } from "./suggest.js";

/** What this installed Forge writes in a repo. */
export type Package = { commit: string; story: string };

export type SetupFile = {
  path: string;
  content: string;
  state: "new" | "same" | "different";
  /** What would change, when the repo has another file there. */
  diff?: string | undefined;
};
export type Setup = {
  /** Where the PR goes. */
  base: Base;
  defaultBranch: string;
  /** Where the work happens, and Forge opens its PRs. */
  work: string;
  /** Another branch that most of the newest PRs go to. */
  suggested?: string | undefined;
  found: string[];
  /** The commands for what was found. */
  app: Config["app"];
  files: SetupFile[];
  todo: string[];
};

export type SetupChoice = {
  work?: string | undefined;
  /** Without it, the PR goes to the branch where the work happens. */
  target?: string | undefined;
};

/** What `forge init` would write in a repo, without a checkout. */
export async function readSetup(
  api: Api,
  repo: string,
  own: Package,
  { work: chosen, target }: SetupChoice = {},
  at?: Base,
): Promise<Setup> {
  const main = await defaultBranch(api, repo);
  const work = chosen ?? main;
  if (target !== undefined && target !== work && target !== main) {
    throw new ExplainedError(
      `The files belong on \`${work}\` and \`${main}\`. Choose one of them.`,
    );
  }
  const [base, suggested] = await Promise.all([
    at ?? readBase(api, repo, target ?? work),
    chosen === undefined ? busiestBranch(api, repo, main) : undefined,
  ]);
  const root = await listFolder(api, repo, base.sha);
  const names = root.map(({ path }) => path);
  if (!names.includes("package.json")) {
    throw new ExplainedError(
      `${repo} has no package.json in its root folder, so Forge cannot find its commands. Set it up by hand with the README of Forge.`,
    );
  }
  if (root.some(({ path, type }) => path === ".github" && type !== "tree")) {
    throw new ExplainedError(`.github in ${repo} is not a folder. Replace it and try again.`);
  }
  const read = (path: string) => readText(api, repo, base.sha, path);
  const paths: string[] = [...Object.values(INIT_PATHS), RESTRICTIONS_WORKFLOW];
  const [packageJson = "", pnpmWorkspace, yarnLock, ...old] = await Promise.all([
    read("package.json"),
    names.includes("pnpm-workspace.yaml") ? read("pnpm-workspace.yaml") : undefined,
    // A very large one is not read, and then the command for newer versions is used.
    names.includes("yarn.lock") ? read("yarn.lock").catch(() => undefined) : undefined,
    ...paths.map(read),
  ]);
  const before = new Map(paths.map((path, i) => [path, old[i]]));
  const reader = readerOf(api, repo, base.sha);
  const packages = await findPackages({ packageJson, pnpmWorkspace }, reader);
  const baseBranch = work === main ? undefined : work;
  let plan: ReturnType<typeof planInit>;
  try {
    const workflow = before.get(INIT_PATHS.workflow);
    const config = before.get(INIT_PATHS.config);
    const restrictions = before.get(RESTRICTIONS_WORKFLOW);
    const facts = {
      ...{ packageJson, rootFiles: names, yarnLock, packages },
      ...{ workflow, config, restrictions },
    };
    plan = planInit({ facts, baseBranch, ...own });
  } catch (error) {
    // Its messages are for people.
    throw new ExplainedError(error instanceof Error ? error.message : String(error));
  }
  const files = plan.files.map(({ path, content }): SetupFile => {
    const text = before.get(path)?.replaceAll("\r\n", "\n");
    if (text === undefined) return { path, content, state: "new" };
    const next = content.replaceAll("\r\n", "\n");
    if (text === next) return { path, content, state: "same" };
    return { path, content, state: "different", diff: lineDiff(text, next) };
  });
  const todo = baseBranch
    ? [
        `These files must be on \`${work}\` and on \`${main}\`: GitHub starts Forge from \`${main}\`, and a run takes its settings from \`${work}\`. Merge one into the other as you always do, or open a pull request for each here.`,
        ...plan.todo,
      ]
    : plan.todo;
  const { found, app } = plan;
  return { base, defaultBranch: main, work, suggested, found, app, files, todo };
}

const readerOf = (api: Api, repo: string, sha: string): PackageReader => ({
  folders: async (folder) =>
    (await listFolder(api, repo, sha, folder)).flatMap(({ path, type }) =>
      type === "tree" ? [path] : [],
    ),
  text: (path) => readText(api, repo, sha, path),
});

/** The packages of a repo at a commit. */
export async function packagesAt(api: Api, repo: string, sha: string): Promise<PackageFacts[]> {
  const reader = readerOf(api, repo, sha);
  const [packageJson = "{}", pnpmWorkspace] = await Promise.all(
    ["package.json", "pnpm-workspace.yaml"].map(reader.text),
  );
  return findPackages({ packageJson, pnpmWorkspace }, reader);
}

/** The branch that more than half of the newest PRs go to, when that is not the default one. */
async function busiestBranch(api: Api, repo: string, main: string): Promise<string | undefined> {
  const schema = z.array(z.object({ base: z.object({ ref: z.string() }) }));
  try {
    const pulls = await api.get(`repos/${repo}/pulls?state=all&per_page=30`, schema);
    const names = pulls.map(({ base }) => base.ref);
    return names.find(
      (name) => name !== main && names.filter((other) => other === name).length > names.length / 2,
    );
  } catch (error) {
    // It is only a suggestion.
    if (error instanceof NoAccessError) return undefined;
    throw error;
  }
}

/** Opens the PR with the files that a person chose, made again from the commit that they saw. */
export async function openSetup(
  api: Api,
  repo: string,
  own: Package,
  yes: { base: Base; paths: string[]; work?: string | undefined },
) {
  const choice = { work: yes.work, target: yes.base.branch };
  const { files, todo } = await readSetup(api, repo, own, choice, yes.base);
  const chosen = files.filter(({ path, state }) => yes.paths.includes(path) && state !== "same");
  if (chosen.length === 0)
    throw new ExplainedError("There is no file to add. Choose at least one.");
  return openPull(api, repo, {
    base: yes.base,
    files: chosen.map(({ path, content }) => ({ path, content })),
    name: "setup",
    title: "Set up Forge",
    body: `These are the files of \`forge init\`, made by the local page of Forge.\n\nStill to do:\n\n${todo.map((step, i) => `${i + 1}. ${step.replaceAll("\n", "\n   ")}`).join("\n")}`,
  });
}

/** What a person can choose for the runs, the same for every repo. */
export type AgentChoices = {
  /** The defaults of each agent, to start from when a person chooses the other one. */
  agents: Config["agent"][];
  guide: AgentGuide;
  /** The day on which a person checked the models of the guide. */
  modelsChecked: string;
};
export type Settings = AgentChoices & { base: Base; exists: boolean; values: EditableConfig };

export const agentChoices = (): AgentChoices => ({
  agents: RUNTIMES.map((runtime) => parseConfig(`agent: { runtime: ${runtime} }`).agent),
  guide: AGENT_GUIDE,
  modelsChecked: MODELS_CHECKED,
});

/** The `forge.yml` that a run takes: that of `base_branch`, when the default branch names one. */
export async function readConfig(api: Api, repo: string) {
  const main = await readBase(api, repo);
  const first = await readText(api, repo, main.sha, INIT_PATHS.config);
  const work = parseConfig(first).base_branch;
  const other = work && work !== main.branch ? work : undefined;
  const base = other ? await readWork(api, repo, other, main.branch) : main;
  const source = other ? await readText(api, repo, base.sha, INIT_PATHS.config) : first;
  if (other && source === undefined) {
    throw new ExplainedError(
      `The branch \`${other}\` has no \`forge.yml\`, and a run takes its settings from there. Bring the file from \`${main.branch}\` to \`${other}\` and try again.`,
    );
  }
  const config: Config = parseConfig(source);
  return { base, source, config };
}

export async function readSettings(api: Api, repo: string): Promise<Settings> {
  const { base, source, config } = await readConfig(api, repo);
  const { agent, app, forgedev = NO_FORGEDEV, other_agents = [] } = config;
  return {
    base,
    exists: source !== undefined,
    values: { agent, app, forgedev, other_agents },
    ...agentChoices(),
  };
}

/** The branch that runs work from: `base_branch` of the default branch, or that one itself. */
export async function readWorkBase(api: Api, repo: string): Promise<Base> {
  const main = await readBase(api, repo);
  const work = parseConfig(await readText(api, repo, main.sha, INIT_PATHS.config)).base_branch;
  return work && work !== main.branch ? readWork(api, repo, work, main.branch) : main;
}

async function readWork(api: Api, repo: string, branch: string, main: string): Promise<Base> {
  try {
    return await readBase(api, repo, branch);
  } catch (error) {
    if (!(error instanceof NoAccessError) || error.status !== 404) throw error;
    throw new ExplainedError(
      `The branch \`${branch}\` of \`base_branch\` in \`forge.yml\` does not exist. Create it, or correct the name in \`${main}\`, and try again.`,
    );
  }
}

/** Opens a PR with the new values, which are checked like in a run. */
export async function openSettings(
  api: Api,
  repo: string,
  { base, values }: { base: Base; values: EditableConfig },
) {
  const source = await readText(api, repo, base.sha, INIT_PATHS.config);
  const { forgedev, other_agents = [] } = values;
  const old = parseConfig(source);
  const isNew = {
    forgedev: forgedev && !old.forgedev && !isDeepStrictEqual(forgedev, NO_FORGEDEV),
    others: other_agents.length > 0 && !old.other_agents,
  };
  if (isNew.forgedev || isNew.others) {
    // An older Forge stops every run at a line that it does not know.
    const forge = await forgeSource(api, repo, (await readBase(api, repo)).branch);
    const refuse = (what: string) => {
      throw new ExplainedError(
        `The workflow of this repo uses a Forge that does not know ${what}, so every run would stop. Update the commit in its workflow first.`,
      );
    };
    if (isNew.forgedev && !(forge && (await knowsForgeDev(api, forge)))) {
      refuse("these settings of ForgeDev");
    }
    if (isNew.others && !(forge && (await knowsOtherAgents(api, forge)))) refuse("other agents");
  }
  return openConfig(api, repo, base, source, editConfig(source, values));
}

/** Opens a PR that changes one model, when the file still has the one that the person saw. */
export async function openModel(
  api: Api,
  repo: string,
  { part, from, to }: Pick<ModelAdvice, "part" | "from" | "to">,
) {
  const { base, source, config } = await readConfig(api, repo);
  const has = part === "agent" ? setupOf(config.agent) : config[part];
  const now = typeof has === "object" ? has : undefined;
  if (now?.model !== from.model || (now.effort ?? null) !== from.effort) {
    throw new ExplainedError("`forge.yml` changed after this advice. Reload the page.");
  }
  return openConfig(api, repo, base, source, editModel(source, { part, to }));
}

async function openConfig(
  api: Api,
  repo: string,
  base: Base,
  source: string | undefined,
  content: string,
) {
  if (content === (source ?? "")) {
    throw new ExplainedError("These are the settings that the repo has now. Change one first.");
  }
  const diff = lineDiff(source ?? "", content)
    .split("\n")
    .filter((line) => /^[-+]./.test(line));
  const fence = "`".repeat(
    Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length)) + 1,
  );
  return openPull(api, repo, {
    base,
    files: [{ path: INIT_PATHS.config, content }],
    name: "settings",
    title: "Change the settings of Forge",
    body: `Made with the local page of Forge.\n\n${fence}diff\n${diff.join("\n")}\n${fence}`,
  });
}
