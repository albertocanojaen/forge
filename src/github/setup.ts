import { type Config, parseConfig, RUNTIMES } from "../core/config.js";
import { type EditableConfig, editConfig } from "../core/edit-config.js";
import { ExplainedError } from "../core/failure.js";
import { INIT_PATHS, lineDiff, planInit } from "../core/init.js";
import type { Api } from "./api.js";
import { type Base, listFolder, openPull, readBase, readText } from "./repo-files.js";

/** What this installed Forge writes in a repo. */
export type Package = { commit: string; story: string };

export type SetupFile = {
  path: string;
  content: string;
  state: "new" | "same" | "different";
  /** What would change, when the repo has another file there. */
  diff?: string | undefined;
};
export type Setup = { base: Base; found: string[]; files: SetupFile[]; todo: string[] };

/** What `forge init` would write in a repo, without a checkout. */
export async function readSetup(api: Api, repo: string, own: Package, at?: Base): Promise<Setup> {
  const base = at ?? (await readBase(api, repo));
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
  const [packageJson = "", yarnLock, ...old] = await Promise.all([
    read("package.json"),
    // A very large one is not read, and then the command for newer versions is used.
    names.includes("yarn.lock") ? read("yarn.lock").catch(() => undefined) : undefined,
    ...Object.values(INIT_PATHS).map(read),
  ]);
  const before = new Map(Object.values(INIT_PATHS).map((path, i) => [path as string, old[i]]));
  let plan: ReturnType<typeof planInit>;
  try {
    plan = planInit({ facts: { packageJson, rootFiles: names, yarnLock }, ...own });
  } catch (error) {
    // Its messages are for people.
    throw new ExplainedError(error instanceof Error ? error.message : String(error));
  }
  const files = plan.files.map(({ path, content }): SetupFile => {
    const text = before.get(path)?.replaceAll("\r\n", "\n");
    if (text === undefined) return { path, content, state: "new" };
    if (text === content) return { path, content, state: "same" };
    return { path, content, state: "different", diff: lineDiff(text, content) };
  });
  return { base, found: plan.found, files, todo: plan.todo };
}

/** Opens the PR with the files that a person chose, made again from the commit that they saw. */
export async function openSetup(
  api: Api,
  repo: string,
  own: Package,
  yes: { base: Base; paths: string[] },
) {
  const { files, todo } = await readSetup(api, repo, own, yes.base);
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

export type Settings = {
  base: Base;
  exists: boolean;
  values: EditableConfig;
  /** The defaults of each agent, to start from when a person chooses the other one. */
  agents: Config["agent"][];
};

export async function readSettings(api: Api, repo: string): Promise<Settings> {
  const base = await readBase(api, repo);
  const source = await readText(api, repo, base.sha, INIT_PATHS.config);
  const { agent, app }: Config = parseConfig(source);
  const agents = RUNTIMES.map((runtime) => parseConfig(`agent: { runtime: ${runtime} }`).agent);
  return { base, exists: source !== undefined, values: { agent, app }, agents };
}

/** Opens a PR with the new values, which are checked like in a run. */
export async function openSettings(
  api: Api,
  repo: string,
  { base, values }: { base: Base; values: EditableConfig },
) {
  const path = INIT_PATHS.config;
  const source = await readText(api, repo, base.sha, path);
  const content = editConfig(source, values);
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
    files: [{ path, content }],
    name: "settings",
    title: "Change the settings of Forge",
    body: `Made with the local page of Forge.\n\n${fence}diff\n${diff.join("\n")}\n${fence}`,
  });
}
