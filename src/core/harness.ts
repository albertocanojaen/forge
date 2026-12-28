import { createHash } from "node:crypto";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { ExplainedError } from "./failure.js";
import { lineDiff } from "./init.js";

/** Where the resources for agents come from, when nobody names another place. */
export const HARNESS_SOURCE = "albertocanojaen/forge-harness";
/** What a person chose. They can change it by hand and run `forge harness sync`. */
export const CHOICE_FILE = ".forge/harness.yml";
/** What Forge wrote, so that it knows later which texts are still its own. */
export const LOCK_FILE = ".forge/harness.lock";
export const INDEX_FILE = "built/index.yml";

export const ENVIRONMENTS = {
  "claude-code": "Claude Code",
  copilot: "GitHub Copilot in an editor",
  "copilot-cli": "Copilot CLI",
  opencode: "OpenCode",
} as const;
export type Environment = keyof typeof ENVIRONMENTS;
const environment = z.enum(Object.keys(ENVIRONMENTS) as [Environment, ...Environment[]]);

/** What the agents of a person may cost. A catalog can have other files for each. */
export const LEVELS = {
  economy: {
    name: "Economy",
    about: "Small and clear work, on cheap models",
  },
  balanced: { name: "Balanced", about: "Most work" },
  thorough: { name: "Thorough", about: "Difficult work, on strong models" },
} as const;
export type Level = keyof typeof LEVELS;
const level = z.enum(Object.keys(LEVELS) as [Level, ...Level[]]);

const id = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use small letters, digits and "-"');
const hash = z.string().regex(/^[0-9a-f]{64}$/);

export const choiceSchema = z.strictObject({
  source: z
    .string()
    .regex(/^(\.{0,2}\/.*|[\w.-]+\/(?!\.{1,2}$)[\w.-]+)$/, 'write "owner/name" or a folder')
    .default(HARNESS_SOURCE),
  environments: z.array(environment).min(1, "write at least one environment"),
  /** Without it, the files are the ones that a catalog has for everybody. */
  level: level.optional(),
  bundles: z.record(id, z.strictObject({ mcps: z.array(id).default([]) }).nullable()),
});
export type Choice = z.infer<typeof choiceSchema>;

const JSON_FILES = [".mcp.json", ".vscode/mcp.json", ".github/mcp.json", "opencode.json"];
const FOLDERS =
  /^(\.claude\/(skills|agents|rules|commands)|\.github\/(skills|agents|instructions|prompts)|\.opencode\/(skills|agents|rules|commands))\//;
const isPlain = (path: string) =>
  path.split("/").every((part) => /^(?!\.{1,2}$)[\w.-]+$/.test(part));

const fileSchema = z
  .object({ path: z.string(), source: z.string(), sha256: hash, merge: z.literal(true).optional() })
  // Nothing here can start by itself, as a workflow or a hook does.
  .refine(
    ({ path, merge }) => isPlain(path) && (merge ? JSON_FILES.includes(path) : FOLDERS.test(path)),
    { error: "Forge does not write at this path" },
  )
  .refine(({ source }) => isPlain(source), { error: "this is not a path in the catalog" });
const levelFileSchema = fileSchema.refine(({ merge }) => !merge, {
  error: "a level can only have whole files",
});
/** What a level gives an agent, in the words of the program. Only for people to read. */
const setupSchema = z.object({ model: z.string().max(100), effort: z.string().max(20) });
const agentSchema = z.object({ id, levels: z.partialRecord(level, setupSchema) });
export type AgentSetup = z.infer<typeof agentSchema>;
const indexSchema = z.object({
  format: z.literal(1),
  version: z.string().max(40),
  bundles: z.array(
    z.object({
      id,
      step: z.string(),
      description: z.string(),
      conflicts: z.array(id),
      /** The npm packages that it is for. An older catalog does not say it. */
      packages: z.array(z.string().max(214)).max(50).default([]),
      environments: z.partialRecord(
        environment,
        z.object({
          files: z.array(fileSchema),
          optional: z.array(z.object({ id, files: z.array(fileSchema) })),
          /** Each file is instead of the one in `files` with the same path, or one more. */
          levels: z.partialRecord(level, z.array(levelFileSchema)).default({}),
          agents: z.array(agentSchema).default([]),
          notes: z.array(z.string()),
        }),
      ),
      mcps: z.array(z.object({ id, description: z.string(), variables: z.array(z.string()) })),
    }),
  ),
});
export type HarnessIndex = z.infer<typeof indexSchema>;
export type SourceFile = z.infer<typeof fileSchema>;

const entrySchema = z.strictObject({
  path: z
    .string()
    .refine((path) => isPlain(path) && (JSON_FILES.includes(path) || FOLDERS.test(path))),
  /** The place in a JSON file, which has things of other people too. */
  at: z.array(z.string()).min(2).max(3).optional(),
  sha256: hash,
  /** A person chose to keep their own text instead of this one. */
  kept: z.literal(true).optional(),
});
const lockSchema = z.strictObject({
  /** Empty for a catalog in a folder. */
  commit: z.string().regex(/^([0-9a-f]{40}([0-9a-f]{24})?)?$/),
  version: z.string(),
  /** Of the choice that these files are for. */
  choice: hash,
  files: z.array(entrySchema),
});
export type Lock = z.infer<typeof lockSchema>;
type Entry = Lock["files"][number];

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
// Git on Windows can change the line ends.
const unix = (text: string) => text.replaceAll("\r\n", "\n");

function read<T>(source: string, schema: z.ZodType<T>, wrong: (why: string) => string): T {
  let value: unknown;
  try {
    value = parse(source);
  } catch {
    throw new ExplainedError(wrong("It is not YAML."));
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new ExplainedError(wrong(`${issue?.path.join(".")}: ${issue?.message}.`));
}
export const parseIndex = (source: string): HarnessIndex =>
  read(
    source,
    indexSchema,
    (why) => `Forge cannot use this catalog. ${why} Update Forge, or choose another catalog.`,
  );
export const parseChoice = (source: string): Choice =>
  read(
    source,
    choiceSchema,
    (why) => `${CHOICE_FILE} is not right. ${why} Correct it and try again.`,
  );
export const parseLock = (source: string): Lock =>
  read(
    source,
    lockSchema,
    (why) => `${LOCK_FILE} is not right. ${why} Take it back from Git and try again.`,
  );

export const choiceText = (choice: Choice): string =>
  `# What this repo has of the harness. Change it, and then run "forge harness sync".\n${stringify(choice)}`;
const lockText = (lock: Lock): string =>
  `# Written by "forge harness". Do not change it.\n${stringify(lock)}`;
const choiceHash = ({ source, environments, bundles, level }: Choice) =>
  sha256(
    JSON.stringify([
      source,
      [...environments].sort(),
      Object.keys(bundles)
        .sort()
        .map((name) => [name, [...(bundles[name]?.mcps ?? [])].sort()]),
      // Not there without one, so that the lock of an older Forge still fits.
      ...(level ? [level] : []),
    ]),
  );
export const isFor = (lock: Lock, choice: Choice): boolean => lock.choice === choiceHash(choice);

/**
 * If a repo has the newest version of a catalog. By its number and not by the commit, because a
 * commit can change something that no repo gets.
 */
export const isNewest = (
  { choice, lock }: { choice: Choice; lock: Lock | undefined },
  { source, version }: { source: string; version: string },
): boolean => choice.source === source && lock?.version === version;

/** If a catalog has other files for the levels. */
export const hasLevels = ({ bundles }: HarnessIndex): boolean =>
  bundles.some(({ environments }) =>
    Object.values(environments).some(({ levels }) => Object.keys(levels).length > 0),
  );

/** The files of the catalog that a choice needs, each one once. */
export function sourcesOf(index: HarnessIndex, choice: Choice): SourceFile[] {
  const names = Object.keys(choice.bundles);
  const { level } = choice;
  if (level && names.length > 0 && !hasLevels(index)) {
    throw new ExplainedError(
      `Version ${index.version} of the harness has no levels. Remove "level: ${level}" from ${CHOICE_FILE}, or leave out "--level". A newer version can have them: run "forge harness update".`,
    );
  }
  const files = names.flatMap((name) => {
    const bundle = index.bundles.find((one) => one.id === name);
    if (!bundle) {
      const known = index.bundles.map((one) => one.id).join(", ");
      throw new ExplainedError(
        `Version ${index.version} of the harness has no bundle "${name}". It has: ${known}. A newer version can have more: run "forge harness update".`,
      );
    }
    const other = bundle.conflicts.find((one) => names.includes(one));
    if (other) {
      throw new ExplainedError(
        `The bundles "${name}" and "${other}" cannot be in the same repo. Choose one of them.`,
      );
    }
    const mcps = choice.bundles[name]?.mcps ?? [];
    return choice.environments.flatMap((environment) => {
      const { files, optional, levels } = bundle.environments[environment] ?? {
        ...{ files: [], optional: [], levels: {} },
      };
      const special = (level && levels[level]) ?? [];
      const own = [
        ...files.filter(({ path }) => !special.some((one) => one.path === path)),
        ...special,
      ];
      const chosen = mcps.map((mcp) => {
        const found = optional.find((one) => one.id === mcp);
        if (found) return found.files;
        const known = optional.map((one) => one.id).join(", ") || "none";
        throw new ExplainedError(
          `The bundle "${name}" has no optional MCP server "${mcp}". It has: ${known}.`,
        );
      });
      return [...own, ...chosen.flat()];
    });
  });
  const all = new Map<string, SourceFile>();
  for (const file of files) {
    const key = file.merge ? `${file.path} ${file.sha256}` : file.path;
    if ((all.get(key)?.sha256 ?? file.sha256) !== file.sha256) {
      throw new ExplainedError(
        `Two bundles have another text for ${file.path}. Choose one of them, and tell the owner of the catalog.`,
      );
    }
    all.set(key, file);
  }
  return [...all.values()];
}

/** Says if a file of the catalog is the one that its index names. */
export function checked(file: SourceFile, content: string | undefined): string {
  if (content !== undefined && sha256(content) === file.sha256) return content;
  throw new ExplainedError(
    `${file.source} of the catalog is not the file that its index names, so nothing was changed. Tell the owner of the catalog.`,
  );
}

/** A whole file, or one entry in a JSON file. */
type Piece = { path: string; at?: string[]; content: string };
const nameOf = ({ path, at }: { path: string; at?: string[] | undefined }) =>
  at ? `${path}: ${at.join(".")}` : path;

type Json = { [name: string]: unknown };
const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const json = (value: unknown, indent: string | number = 2) =>
  `${JSON.stringify(value, undefined, indent)}\n`;

function parseJson(path: string, text: string): Json {
  try {
    const value: unknown = JSON.parse(text);
    if (isJson(value)) return value;
  } catch {}
  throw new ExplainedError(
    `Forge cannot add to ${path}, because it is not plain JSON. Remove its comments, or correct it, and try again.`,
  );
}

/** Where a catalog may add something in each JSON file. */
const LISTS: Record<string, string[][]> = {
  ".mcp.json": [["mcpServers"]],
  ".github/mcp.json": [["mcpServers"]],
  ".vscode/mcp.json": [["servers"]],
  "opencode.json": [["mcp", "servers"]],
};
const lookUp = (value: unknown, at: string[]): unknown =>
  at.reduce(
    (inside, name) => (isJson(inside) && Object.hasOwn(inside, name) ? inside[name] : undefined),
    value,
  );

function piecesOf(path: string, content: string, merge: boolean): Piece[] {
  if (!merge) return [{ path, content }];
  const value = parseJson(path, content);
  const pieces = (LISTS[path] ?? []).flatMap((list) =>
    Object.entries((lookUp(value, list) as Json | undefined) ?? {}).map(([name, entry]) => ({
      path,
      at: [...list, id.parse(name)],
      content: json(entry),
    })),
  );
  const rules =
    path === "opencode.json" && Array.isArray(value.instructions) ? value.instructions : [];
  for (const rule of rules) {
    if (typeof rule === "string" && isPlain(rule) && FOLDERS.test(rule)) {
      pieces.push({ path, at: ["instructions", rule], content: json(rule) });
    }
  }
  return pieces;
}

/** The text of a piece in a repo now. */
function current({ path, at }: Pick<Entry, "path" | "at">, text: string | undefined) {
  if (text === undefined || !at) return text === undefined ? undefined : unix(text);
  const value = parseJson(path, text);
  if (at[0] === "instructions") {
    const rules = value.instructions;
    return Array.isArray(rules) && rules.includes(at[1]) ? json(at[1]) : undefined;
  }
  const entry = lookUp(value, at);
  return entry === undefined ? undefined : json(entry);
}

/** The same for one repo: the text of a file, or `undefined` when there is none. */
export type ReadFile = (path: string) => string | undefined;

export type HarnessChange = {
  /** The path, and the place in a JSON file. */
  name: string;
  /**
   * new: there is nothing. update: Forge wrote the text that is there. remove: the same, and it is
   * not needed any more. yours: somebody else wrote it, so a person decides. kept: they decided.
   * left: it is not needed any more, but somebody changed it.
   */
  state: "new" | "same" | "update" | "remove" | "yours" | "kept" | "left";
  content?: string | undefined;
  /** What would change in the repo. */
  diff?: string | undefined;
};
type Step = HarnessChange & { piece: Piece | Entry };
export type HarnessPlan = { steps: Step[]; lock: Omit<Lock, "files"> };

/** Compares the catalog with the repo. Changes nothing. */
export function planHarness(input: {
  /** With the text of each. */
  files: (SourceFile & { content: string })[];
  choice: Choice;
  commit: string;
  version: string;
  lock: Lock | undefined;
  readFile: ReadFile;
}): HarnessPlan {
  const { files, choice, commit, version, lock, readFile } = input;
  const old = new Map(lock?.files.map((entry) => [nameOf(entry), entry]));
  const wanted = new Map<string, Piece>();
  for (const { path, content, merge } of files) {
    for (const piece of piecesOf(path, unix(content), merge === true)) {
      const same = wanted.get(nameOf(piece));
      if (same && same.content !== piece.content) {
        throw new ExplainedError(
          `Two bundles have another text for ${nameOf(piece)}. Choose one of them, and tell the owner of the catalog.`,
        );
      }
      wanted.set(nameOf(piece), piece);
    }
  }
  const steps = [...wanted].map(([name, piece]): Step => {
    const { content } = piece;
    const now = current(piece, readFile(piece.path));
    const before = old.get(name);
    if (now === undefined) return { name, state: "new", content, piece };
    if (now === content) return { name, state: "same", piece };
    const diff = lineDiff(now, content);
    if (before && !before.kept && sha256(now) === before.sha256) {
      return { name, state: "update", content, diff, piece };
    }
    // The person has decided about this very text.
    const kept = before?.kept && before.sha256 === sha256(content);
    return { name, state: kept ? "kept" : "yours", content, diff, piece };
  });
  for (const [name, entry] of old) {
    if (wanted.has(name)) continue;
    const now = current(entry, readFile(entry.path));
    if (now === undefined || entry.kept) continue;
    const state = sha256(now) === entry.sha256 ? "remove" : "left";
    steps.push({ name, state, piece: entry });
  }
  steps.sort((a, b) => (a.name < b.name ? -1 : 1));
  return { steps, lock: { commit, version, choice: choiceHash(choice) } };
}

/** The files to write, where `null` is one to delete. `replace` has the names of what a person gives up. */
export function writeHarness(
  { steps, lock }: HarnessPlan,
  { choice, replace, readFile }: { choice: Choice; replace: string[]; readFile: ReadFile },
): Map<string, string | null> {
  const files = new Map<string, string | null>();
  const entries: Entry[] = [];
  const edits = new Map<string, Step[]>();
  for (const step of steps) {
    const { piece, state, name } = step;
    const { path, at } = piece;
    if ("content" in piece) {
      const keep = state === "kept" || (state === "yours" && !replace.includes(name));
      const place = { path, ...(at && { at }) };
      entries.push({ ...place, sha256: sha256(piece.content), ...(keep && { kept: true }) });
      if (keep || state === "same") continue;
    } else if (state !== "remove") continue;
    if (at) edits.set(path, [...(edits.get(path) ?? []), step]);
    else files.set(path, "content" in piece ? piece.content : null);
  }
  for (const [path, all] of edits) files.set(path, editJson(path, readFile(path), all));
  const texts = {
    [CHOICE_FILE]: choiceText(choice),
    [LOCK_FILE]: lockText({ ...lock, files: entries }),
  };
  const empty = Object.keys(choice.bundles).length === 0;
  for (const [path, text] of Object.entries(texts)) {
    const now = readFile(path);
    if (empty) {
      if (now !== undefined) files.set(path, null);
      // The comments of a person stay when the choice is the same.
    } else if (
      now === undefined ||
      (path === CHOICE_FILE ? !isFor(lockFor(lock), parseChoice(now)) : unix(now) !== text)
    ) {
      files.set(path, text);
    }
  }
  return files;
}
const lockFor = (lock: Omit<Lock, "files">): Lock => ({ ...lock, files: [] });

/** Changes only the entries of the catalog. Gives `null` when nothing else is left. */
function editJson(path: string, text: string | undefined, steps: Step[]): string | null {
  const value = text === undefined ? {} : parseJson(path, text);
  if (text === undefined && path === "opencode.json")
    value.$schema = "https://opencode.ai/config.json";
  for (const { piece } of steps) {
    const at = piece.at ?? [];
    const entry: unknown = "content" in piece ? JSON.parse(piece.content) : undefined;
    if (at[0] === "instructions") {
      const rules: unknown[] = Array.isArray(value.instructions) ? value.instructions : [];
      const others = rules.filter((rule) => rule !== at[1]);
      value.instructions = entry === undefined ? others : [...others, entry];
      if (entry === undefined && others.length === 0) delete value.instructions;
      continue;
    }
    setIn(value, at, entry, path);
  }
  const left = Object.keys(value).filter((name) => name !== "$schema");
  if (left.length === 0) return null;
  return json(value, /^[ \t]+(?=")/m.exec(text ?? "")?.[0] ?? 2);
}

function setIn(value: Json, [name = "", ...rest]: string[], entry: unknown, path: string): void {
  if (rest.length === 0) {
    if (entry === undefined) delete value[name];
    else value[name] = entry;
    return;
  }
  const inside = value[name] ?? {};
  if (!isJson(inside)) {
    throw new ExplainedError(`"${name}" in ${path} is not an object. Correct it and try again.`);
  }
  setIn(inside, rest, entry, path);
  if (Object.keys(inside).length === 0) delete value[name];
  else value[name] = inside;
}

/** What is not as Forge wrote it. Needs no network. */
export function driftOf(lock: Lock, choice: Choice, readFile: ReadFile): string[] {
  const problems = lock.files.flatMap((entry) => {
    if (entry.kept) return [];
    const now = current(entry, readFile(entry.path));
    if (now === undefined) return [`${nameOf(entry)} is missing`];
    return sha256(now) === entry.sha256 ? [] : [`${nameOf(entry)} was changed by hand`];
  });
  if (!isFor(lock, choice))
    problems.push(`${CHOICE_FILE} was changed, but the files are not made yet`);
  return problems;
}

/** The environments that a repo seems to be for. */
export function findEnvironments(has: (path: string) => boolean): Environment[] {
  const signs: [Environment, string[]][] = [
    ["claude-code", [".claude", "CLAUDE.md", ".mcp.json"]],
    ["copilot", [".vscode/mcp.json", ".github/copilot-instructions.md", ".github/prompts"]],
    ["copilot-cli", [".github/mcp.json"]],
    ["opencode", ["opencode.json", ".opencode"]],
  ];
  return signs.flatMap(([name, paths]) => (paths.some(has) ? [name] : []));
}

/** The settings of programs that check the format of all files, and where each one leaves some out. */
const FORMATTERS = [
  { name: "Biome", settings: ["biome.json", "biome.jsonc"], ignores: [] },
  {
    name: "Prettier",
    settings: [".prettierrc", ".prettierrc.json", ".prettierrc.yaml", "prettier.config.js"],
    ignores: [".prettierignore"],
  },
];
/** Forge reads these to say what to do, and never changes them. */
export const FORMATTER_FILES = FORMATTERS.flatMap(({ settings, ignores }) => [
  ...settings,
  ...ignores,
]);
/** Where the files of an environment are, but not the ones of a person next to them. */
const PLACES: Record<Environment, string[]> = {
  "claude-code": [".claude", ".mcp.json"],
  copilot: [".github", ".vscode/mcp.json"],
  "copilot-cli": [".github"],
  opencode: [".opencode", "opencode.json"],
};

/** The files of the harness have a form of their own, so a check of the format would fail. */
function formatNotes(choice: Choice, readFile: ReadFile): string[] {
  const places = [...new Set(choice.environments.flatMap((one) => PLACES[one]))];
  return FORMATTERS.flatMap(({ name, settings, ignores }) => {
    const found = settings.find((path) => readFile(path) !== undefined);
    if (!found) return [];
    const texts = [found, ...ignores].map((path) => readFile(path) ?? "").join("\n");
    // Without its folder, a file is out too.
    const open = places.filter((place) => !texts.includes(place.split("/")[0] ?? place));
    const [file = found] = ignores;
    return open.length > 0
      ? [`Leave ${open.join(", ")} out in ${file}, or ${name} can fail on files of the harness.`]
      : [];
  });
}

/** What a person still does after the files are there. */
export function todoOf(index: HarnessIndex, choice: Choice, readFile: ReadFile): string[] {
  const bundles = index.bundles.filter(({ id }) => Object.hasOwn(choice.bundles, id));
  const variables = bundles.flatMap(({ id, mcps }) =>
    mcps
      .filter((one) => choice.bundles[id]?.mcps.includes(one.id))
      .flatMap((one) =>
        one.variables.map((name) => `Set ${name} on your computer, for ${one.id}.`),
      ),
  );
  const notes = bundles.flatMap(({ environments }) =>
    choice.environments.flatMap((one) =>
      (environments[one]?.notes ?? []).map((note) => `${ENVIRONMENTS[one]}: ${note}`),
    ),
  );
  const last = bundles.length > 0 ? ["Start your agent again, so that it reads the files."] : [];
  const formats = bundles.length > 0 ? formatNotes(choice, readFile) : [];
  return [...new Set([...variables, ...formats, ...notes, ...last])];
}
