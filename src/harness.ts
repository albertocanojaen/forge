import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  CHOICE_FILE,
  type Choice,
  choiceSchema,
  driftOf,
  ENVIRONMENTS,
  type Environment,
  findEnvironments,
  HARNESS_SOURCE,
  type HarnessChange,
  hasLevels,
  INDEX_FILE,
  isNewest,
  LEVELS,
  type Level,
  LOCK_FILE,
  parseChoice,
  parseLock,
  planHarness,
  todoOf,
  writeHarness,
} from "./core/harness.js";
import type { Api } from "./github/api.js";
import { fetchFiles, type HarnessCatalog, indexOf, openCatalog } from "./github/harness.js";
import { readTarget, writeTarget } from "./init.js";

const USAGE = `Usage: forge harness [COMMAND] [OPTIONS]

  (nothing)           Choose bundles step by step
  list                Show the bundles, and which ones this repo has
  add BUNDLE...       Add bundles
  remove BUNDLE...    Remove bundles
  update              Take the newest version
  sync                Make the files again after a change of ${CHOICE_FILE}
  check               Say if a file is missing or was changed. Needs no network

Options:
  --for A,B           For which programs: ${Object.keys(ENVIRONMENTS).join(", ")}
  --with A,B          With these optional MCP servers. With "add"
  --level LEVEL       What the agents may cost: ${Object.keys(LEVELS).join(", ")}
  --dry-run           Show the files that differ, and change nothing
  --from PLACE        Another catalog: OWNER/NAME, or a folder such as ../my-harness
  --keep, --replace   Keep or replace every file that you changed, without a question`;

export type HarnessOptions = {
  args: string[];
  folder: string;
  log: (line: string) => void;
  api: Api;
  /** Leave it out when nobody can answer. Then a file that somebody changed stops everything. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
};

const DRY: Record<HarnessChange["state"], string> = {
  new: "New",
  update: "Changes",
  remove: "Goes away",
  yours: "Yours, so Forge asks you",
  left: "Stays, because it was changed",
  same: "Right",
  kept: "Yours stays",
};
const listOf = (text: string | undefined) => text?.split(",").map((one) => one.trim());

/** `forge harness`: gives the agents of a person the bundles of a catalog. */
export async function harness(options: HarnessOptions): Promise<number> {
  const { folder, log, ask, api } = options;
  try {
    const { values, positionals } = parseArgs({
      args: options.args,
      allowPositionals: true,
      options: {
        for: { type: "string" },
        with: { type: "string" },
        from: { type: "string" },
        level: { type: "string" },
        "dry-run": { type: "boolean" },
        keep: { type: "boolean" },
        replace: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    const [command, ...names] = positionals;
    if (values.help) {
      log(USAGE);
      return 0;
    }
    const commands = ["list", "add", "remove", "update", "sync", "check"];
    if (command !== undefined && !commands.includes(command)) {
      throw new Error(`There is no command "${command}".\n\n${USAGE}`);
    }
    const needsNames = command === "add" || command === "remove";
    if (needsNames !== names.length > 0) {
      throw new Error(
        needsNames
          ? `Say which bundle, such as "forge harness ${command} review". "forge harness list" shows them.`
          : `"forge harness ${command}" takes no names.`,
      );
    }
    if (values.keep && values.replace) throw new Error("Use --keep or --replace, not both.");
    if (!existsSync(join(folder, ".git"))) {
      throw new Error(
        "Run this in the root folder of a Git repo, so that you can see each change.",
      );
    }
    const root = realpathSync(folder);
    const readFile = (path: string) => readTarget(root, path);
    const [choiceSource, lockSource] = [readFile(CHOICE_FILE), readFile(LOCK_FILE)];
    const old = choiceSource === undefined ? undefined : parseChoice(choiceSource);
    const lock = lockSource === undefined ? undefined : parseLock(lockSource);

    if (command === "check") {
      if (!old && !lock) throw new Error('This repo has no bundle. Add one with "forge harness".');
      const problems =
        old && lock
          ? driftOf(lock, old, readFile)
          : [`${old ? LOCK_FILE : CHOICE_FILE} is missing`];
      if (problems.length === 0) {
        log(`The files of the harness are right (version ${lock?.version}).`);
        return 0;
      }
      log(
        `${problems.map((one) => `- ${one}`).join("\n")}\n\nRun "forge harness sync" to solve this.`,
      );
      return 1;
    }

    if (["remove", "update", "sync"].includes(command ?? "") && !old) {
      throw new Error('This repo has no bundle. Add one with "forge harness".');
    }
    if (command === undefined && !ask) {
      throw new Error(`Nobody can answer here, so name a command.\n\n${USAGE}`);
    }
    const source = values.from ?? old?.source ?? HARNESS_SOURCE;
    // An update is the only way to another version, so that "add" does not change other files.
    const same = source === old?.source && command !== "update" && command !== "list";
    const catalog = await open(api, root, source, same ? lock?.commit : undefined);
    const { index } = catalog;
    if (command === "list") {
      for (const { id, step, description, mcps } of index.bundles) {
        const has = old && Object.hasOwn(old.bundles, id);
        const extra =
          mcps.length > 0 ? ` (MCP servers: ${mcps.map((one) => one.id).join(", ")})` : "";
        log(`${has ? "*" : " "} ${id.padEnd(14)} ${step}: ${description}${extra}`);
      }
      log(
        `\nVersion ${index.version}. "*" is in this repo${old && lock && !isNewest({ choice: old, lock }, { source, version: index.version }) ? `, at version ${lock.version}. "forge harness update" takes the newest` : ""}.`,
      );
      return 0;
    }

    const found = findEnvironments((path) => existsSync(join(root, path)));
    let environments = (listOf(values.for) as Environment[] | undefined) ?? old?.environments;
    const bundles: Choice["bundles"] = { ...old?.bundles };
    if (values.level && !Object.hasOwn(LEVELS, values.level)) {
      throw new Error(
        `There is no level "${values.level}". You can use: ${Object.keys(LEVELS).join(", ")}.`,
      );
    }
    let level = (values.level as Level | undefined) ?? old?.level;
    if (command === undefined && ask) {
      const yes = async <T extends string>(all: T[], question: (one: T) => string) => {
        const chosen: T[] = [];
        for (const one of all) if (await ask(question(one))) chosen.push(one);
        return chosen;
      };
      if (!values.for) {
        log("Which programs do people use in this repo?");
        environments = await yes(Object.keys(ENVIRONMENTS) as Environment[], (one) => {
          const known = (old?.environments ?? found).includes(one);
          return `  ${ENVIRONMENTS[one]}${known ? " (found here)" : ""}?`;
        });
        if (environments.length === 0)
          throw new Error("Nothing was changed. Choose at least one program.");
      }
      log("\nWhat should the agents get?");
      for (const { id, step, description, mcps } of index.bundles) {
        delete bundles[id];
        const has = old && Object.hasOwn(old.bundles, id) ? " (you have it)" : "";
        if (!(await ask(`  ${step}: ${description}${has}?`))) continue;
        const optional = mcps.map((one) => one.id);
        const about = new Map(mcps.map((one) => [one.id, one.description]));
        bundles[id] = {
          mcps: await yes(optional, (one) => `    With the MCP server ${one}: ${about.get(one)}?`),
        };
      }
      if (!values.level && hasLevels(index)) {
        log("\nWhat may the agents cost? Without an answer it stays as it is.");
        for (const one of Object.keys(LEVELS) as Level[]) {
          const has = one === level ? " (you have it)" : "";
          if (!(await ask(`  ${LEVELS[one].name}: ${LEVELS[one].about}${has}?`))) continue;
          level = one;
          break;
        }
      }
      if (Object.keys(bundles).length === 0 && !old)
        throw new Error("Nothing was changed. You chose no bundle.");
    }
    if (command === "add") {
      const mcps = listOf(values.with);
      const offers = (name: string, mcp: string) =>
        index.bundles.find(({ id }) => id === name)?.mcps.some(({ id }) => id === mcp);
      for (const name of names) {
        // A server that no bundle offers stays, so that the message below says it.
        const own = mcps?.filter(
          (mcp) => offers(name, mcp) || !names.some((other) => offers(other, mcp)),
        );
        bundles[name] = { mcps: own ?? bundles[name]?.mcps ?? [] };
      }
    }
    if (command === "remove") {
      for (const name of names) {
        if (!Object.hasOwn(bundles, name)) throw new Error(`This repo has no bundle "${name}".`);
        delete bundles[name];
      }
    }
    if (!environments) {
      if (found.length === 0) {
        throw new Error(
          `Say for which programs, such as "--for claude-code". You can use: ${Object.keys(ENVIRONMENTS).join(", ")}.`,
        );
      }
      environments = found;
      log(
        `Found here: ${found.map((one) => ENVIRONMENTS[one]).join(", ")}. "--for" chooses others.`,
      );
    }
    const parsed = choiceSchema.safeParse({
      ...{ source, environments, bundles },
      ...(level && { level }),
    });
    if (!parsed.success) {
      const known = Object.keys(ENVIRONMENTS).join(", ");
      throw new Error(`A name is not right. After "--for" you can use: ${known}.`);
    }
    const choice = parsed.data;

    const plan = planHarness({
      files: await fetchFiles(catalog, choice),
      ...{ choice, lock, readFile, commit: catalog.commit, version: index.version },
    });
    if (values["dry-run"]) {
      const open = plan.steps.filter(({ state }) => state !== "same" && state !== "kept");
      for (const { name, state, diff } of open) {
        log(`${DRY[state]}: ${name}${diff ? `\n\n${diff}\n` : ""}`);
      }
      log(open.length > 0 ? "\nNothing was changed." : "No file differs.");
      return 0;
    }
    const replace: string[] = [];
    for (const { name, diff } of plan.steps.filter(({ state }) => state === "yours")) {
      if (values.keep) continue;
      if (values.replace) replace.push(name);
      else {
        log(
          `\n${name} has a text that Forge did not write. The harness has another one:\n\n${diff}\n`,
        );
        if (!ask) {
          throw new Error(
            "Nothing was changed. Run this in a terminal to decide, or add --keep or --replace.",
          );
        }
        if (await ask(`Replace ${name}?`)) replace.push(name);
      }
    }
    const files = writeHarness(plan, { choice, replace, readFile });
    // Looks at every path before the first change. The lock is the last, so a stop in the middle shows.
    const targets = [...files].map(([path, content]) => ({ path, content, old: readFile(path) }));
    targets.sort((a, b) => Number(a.path === LOCK_FILE) - Number(b.path === LOCK_FILE));
    for (const { path, content, old: before } of targets) {
      if (content !== null) writeTarget(root, path, content, before);
      else if (readFile(path) === before && before !== undefined) remove(root, path);
      log(`${content === null ? "Removed" : "Written"}: ${path}`);
    }
    for (const { name, state } of plan.steps) {
      if (state === "left") log(`Not removed, because it was changed: ${name}`);
      if (state === "kept" || (state === "yours" && !replace.includes(name)))
        log(`Yours stays: ${name}`);
    }
    if (targets.length === 0) log(`Nothing to change. This is version ${index.version}.`);
    const todo = todoOf(index, choice, readFile);
    if (targets.length > 0 && todo.length > 0) log(`\n${todo.map((one) => `- ${one}`).join("\n")}`);
    return 0;
  } catch (error) {
    // The message can have text of the repo, which must not send commands to the terminal.
    const reason = error instanceof Error ? error.message : String(error);
    log(`Error: ${reason.replace(/[^\P{Cc}\n\t]/gu, "\uFFFD")}`);
    return 1;
  }
}

function remove(root: string, path: string) {
  unlinkSync(join(root, path));
  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
    if (readdirSync(join(root, folder)).length > 0) return;
    rmdirSync(join(root, folder));
  }
}

async function open(
  api: Api,
  root: string,
  source: string,
  commit: string | undefined,
): Promise<HarnessCatalog> {
  if (!/^\.{0,2}\//.test(source)) return openCatalog(api, source, commit);
  const place = resolve(root, source);
  const read = async (paths: string[]) =>
    paths.map((path) => {
      const file = join(place, path);
      return existsSync(file) ? readFileSync(file, "utf8") : undefined;
    });
  return { commit: "", read, index: indexOf(source, (await read([INDEX_FILE]))[0]) };
}
