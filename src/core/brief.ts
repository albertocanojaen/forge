import { posix } from "node:path";
import { pathsIn } from "./route.js";
import type { WorkItem } from "./work-item.js";

export type SourceFile = { path: string; text: string };
/** What an agent reads before it searches. It has only names from the repo, and no other code. */
export type Brief = {
  files: {
    path: string;
    why: string;
    exports?: string[];
    test?: string;
    /** Files that import it. */
    usedBy?: string[];
  }[];
  /** Similar work that is there already, each with a test. */
  examples: string[];
};
type Story = Pick<WorkItem, "title" | "story" | "criteria" | "readFirst">;

/** About 1,500 tokens. A longer brief costs in every turn of the agent. */
export const MAX_BRIEF = 6_000;
const MAX = { files: 10, examples: 2, usedBy: 3, exports: 8, fileBytes: 200_000 };
/** Words that are in most stories, or in most code. */
const COMMON = new Set(
  "the and for with that this from when then given want can are has have not its see into should must story user users person page app new add show shows use using index main src lib test tests spec type types get set all one two".split(
    " ",
  ),
);
/** Only code, so a file with keys, such as `.env` or `*.pem`, is never read. */
const CODE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|swift|cs|php|exs?|scala|dart|sql|prisma|graphql)$/i;
const MADE =
  /(^|\/)(node_modules|dist|build|out|vendor|generated|__generated__|\.[^/]+)\/|\.min\.js$/i;
const TEST = /[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+$|(^|\/)(tests?|__tests__|e2e)\//i;

/** If the brief may read a file. */
export const isSource = (path: string, bytes: number): boolean =>
  CODE.test(path) && !MADE.test(path) && bytes <= MAX.fileBytes;

/**
 * Finds the files that a story is about by its words. The same story and files always give the same brief, and
 * there is none when nothing fits.
 */
export function buildBrief(story: Story, sources: SourceFile[]): Brief | undefined {
  const all = sources.toSorted((a, b) => compare(a.path, b.path));
  const known = new Set(all.map(({ path }) => path));
  const importers = importersOf(all, known);
  const uses = new Map<string, string[]>();
  for (const [path, from] of importers) for (const one of from) put(uses, one, path);
  const tests = new Map<string, string[]>();
  for (const { path } of all) if (TEST.test(path)) put(tests, testedName(path), path);
  const code = all
    .filter(({ path }) => !TEST.test(path))
    .map((file) => describe(file, { tests, importers, uses }));

  const named = namedIn(story, code);
  const scored = rank(wordsOf(story), code);
  const best = scored[0]?.score ?? 0;
  const chosen = [
    ...scored.filter(({ file }) => named.has(file.path)),
    ...scored.filter(({ file, score }) => !named.has(file.path) && score > best * WORTH),
  ].slice(0, MAX.files);

  const brief: Brief = { files: [], examples: [] };
  const add = (change: Partial<Brief>) => {
    if (JSON.stringify({ ...brief, ...change }).length <= MAX_BRIEF) Object.assign(brief, change);
  };
  for (const { file, fits } of chosen) {
    const { path, exports, test, usedBy } = file;
    const one = {
      path,
      why: named.has(path)
        ? "The story names it."
        : `It has these words of the story: ${fits.slice(0, 5).join(", ")}.`,
      ...(exports.length > 0 && { exports: exports.slice(0, MAX.exports) }),
      ...(test && { test }),
      ...(usedBy.length > 0 && { usedBy: usedBy.slice(0, MAX.usedBy) }),
    };
    add({ files: [...brief.files, one] });
  }
  if (brief.files.length === 0) return undefined;
  for (const path of examplesFor(brief.files[0]?.path ?? "", code, brief)) {
    add({ examples: [...brief.examples, path] });
  }
  return brief;
}

/**
 * How well each file fits the words of a story, the best first. The numbers are from 24 finished
 * stories of Forge, with the files that each one changed, and were checked with 24 others.
 */
function rank(wanted: Map<string, number>, code: Described[]) {
  const seen = new Map(
    [...wanted.keys()].map((word) => [
      word,
      code.filter(({ body, names }) => body.has(word) || names.has(word)).length,
    ]),
  );
  const usual = code.reduce((sum, { length }) => sum + length, 0) / code.length;
  const own = code.map((file) => {
    const parts = [...wanted].map(([word, weight]) => {
      // A word that is in many files says little about one of them.
      const rare = Math.log(1 + code.length / ((seen.get(word) ?? 0) + 1)) ** 1.5;
      // And a long file has every word a few times.
      const often = file.body.get(word) ?? 0;
      const inBody = often / (often + 1.2 * (0.25 + (0.75 * file.length) / usual));
      return { word, score: weight * rare * (2 * inBody + (file.names.get(word) ?? 0)) };
    });
    const fits = parts.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);
    return { file, fits, score: fits.reduce((sum, { score }) => sum + score, 0) };
  });
  const scoreOf = new Map(own.map(({ file, score }) => [file.path, score]));
  return own
    .map(({ file, fits, score }) => {
      // Files that work together change together.
      const near = [...file.uses, ...file.usedBy].map((path) => scoreOf.get(path) ?? 0);
      const most = near.sort((a, b) => b - a).slice(0, NEAR);
      const around = most.reduce((sum, one) => sum + one, 0) / NEAR;
      return { file, score: score + around, fits: fits.map(({ word }) => word) };
    })
    .sort((a, b) => b.score - a.score || compare(a.file.path, b.file.path));
}
const NEAR = 6;
/** The part of the best score that a file needs. */
const WORTH = 0.25;

type Described = {
  path: string;
  /** What its names are about, and how much each word counts. */
  names: Map<string, number>;
  /** How often each word is in it. */
  body: Map<string, number>;
  length: number;
  uses: string[];
  exports: string[];
  test?: string | undefined;
  usedBy: string[];
};

function describe(
  { path, text }: SourceFile,
  { tests, importers, uses }: Record<"tests" | "importers" | "uses", Map<string, string[]>>,
): Described {
  const from = importers.get(path) ?? [];
  const test = testOf(path, tests, from);
  const exports = exportsOf(text);
  const names = new Map<string, number>();
  const count = (texts: string[], weight: number) => {
    for (const word of texts.flatMap(split)) {
      names.set(word, Math.max(names.get(word) ?? 0, weight));
    }
  };
  count([posix.basename(path).replace(/\..*$/, "")], 1.5);
  count(exports, 0.5);
  count([posix.dirname(path)], 0.3);
  const body = new Map<string, number>();
  const words = split(text);
  for (const word of words) body.set(word, (body.get(word) ?? 0) + 1);
  const usedBy = from.filter((one) => !TEST.test(one));
  const own = { exports, test, usedBy, uses: uses.get(path) ?? [] };
  return { path, names, body, length: words.length, ...own };
}

function put(map: Map<string, string[]>, key: string, value: string) {
  const old = map.get(key);
  if (old) old.push(value);
  else map.set(key, [value]);
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The words of a name or a text: "cartTotals" is about "cart" and "total". */
function split(text: string): string[] {
  const parts = text.replace(/(\p{Ll}|\d)(?=\p{Lu})/gu, "$1 ").toLowerCase();
  return parts
    .split(/[^\p{L}\d]+/u)
    .map((word) => (word.length > 3 ? word.replace(/(?<!s)s$/, "") : word))
    .filter((word) => word.length > 2 && !COMMON.has(word));
}

/** The title says best what a story is about. */
function wordsOf({ title, story, criteria }: Story): Map<string, number> {
  const words = new Map<string, number>();
  const count = (texts: string[], weight: number) => {
    for (const word of texts.flatMap(split)) {
      words.set(word, Math.max(words.get(word) ?? 0, weight));
    }
  };
  count([title], 3);
  count(
    criteria.map(({ text }) => text),
    2,
  );
  count([story], 1);
  return words;
}

/** The files that the story names, also without the first folders when only one fits. */
function namedIn({ title, story, criteria, readFirst }: Story, code: Described[]): Set<string> {
  const text = [title, story, ...criteria.map((one) => one.text), readFirst].join("\n");
  const found = pathsIn(text).flatMap((name) => {
    const same = code.filter(({ path }) => path === name || path.endsWith(`/${name}`));
    return same.find(({ path }) => path === name) ?? (same.length === 1 ? same : []);
  });
  return new Set(found.map(({ path }) => path));
}

const EXPORTS = [
  /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s+([\w$]+)/gm,
  /^(?:pub\s+|public\s+|async\s+)*(?:def|class|func|fn|interface|struct|trait|record|model|enum)\s+(?:\([^)\n]{0,80}\)\s*)?([A-Za-z]\w*)/gm,
];
const exportsOf = (text: string): string[] => [
  ...new Set(EXPORTS.flatMap((one) => [...text.matchAll(one)].flatMap(([, name = ""]) => name))),
];

/** The one with the same name that is nearest, or one that imports the file. */
function testOf(path: string, tests: Map<string, string[]>, from: string[]): string | undefined {
  const own = tests.get(withoutEnding(path)) ?? [];
  const near = own.toSorted((a, b) => shared(path, b) - shared(path, a))[0];
  return near ?? from.find((one) => TEST.test(one));
}
const withoutEnding = (path: string) => posix.basename(path).replace(/\.[^.]+$/, "");
/** "cart" for "cart.test.ts" and for "test_cart.py". */
const testedName = (path: string) => withoutEnding(path).replace(/^test_|[._-](test|spec)$/gi, "");

/** How many folders two files have in common. */
function shared(a: string, b: string): number {
  const [one, two] = [a.split("/"), b.split("/")];
  const end = one.findIndex((part, i) => part !== two[i]);
  return end === -1 ? one.length : end;
}

const IMPORT = /\b(?:from|import|require)\s{0,9}\(?\s{0,9}["']([^"'\n]{1,200})["']/g;

/** For each file the ones that import it. Only JavaScript and TypeScript say it with a path. */
function importersOf(files: SourceFile[], known: Set<string>): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const { path, text } of files) {
    const targets = [...text.matchAll(IMPORT)].flatMap(
      ([, name = ""]) => resolve(path, name, known) ?? [],
    );
    for (const target of new Set(targets)) {
      if (target !== path) put(importers, target, path);
    }
  }
  return importers;
}

const ENDINGS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue", ".svelte"];
function resolve(from: string, name: string, known: Set<string>): string | undefined {
  const isOwn = name.startsWith(".");
  // Many projects have "@/" for the folder with their code.
  if (!isOwn && !/^[@~]\//.test(name)) return undefined;
  const root = from.includes("src/") ? from.slice(0, from.lastIndexOf("src/") + 4) : "";
  const folders = isOwn ? [posix.dirname(from)] : [root, root.replace(/src\/$/, "")];
  const plain = isOwn ? name : name.slice(2);
  for (const folder of folders) {
    const path = posix.join(folder, plain);
    // In TypeScript, "./cart.js" is the file `cart.ts`.
    for (const base of [path, path.replace(/\.[cm]?jsx?$/, ""), `${path}/index`]) {
      const found = ENDINGS.map((ending) => base + ending).find((one) => known.has(one));
      if (found) return found;
    }
  }
  return undefined;
}

/** Files of the same sort as the best one, such as another "page.tsx" or "*.controller.ts". */
function examplesFor(best: string, code: Described[], { files }: Brief): string[] {
  const name = posix.basename(best);
  const [, sort = ""] = /^[^.]+(\..+\..+)$/.exec(name) ?? [];
  const isSame = (path: string) =>
    posix.basename(path) === name || (sort !== "" && path.endsWith(sort));
  const isNear = (path: string) =>
    posix.dirname(path) === posix.dirname(best) && posix.extname(path) === posix.extname(best);
  return code
    .filter(({ path, test }) => test && !files.some((one) => one.path === path))
    .filter(({ path }) => isSame(path) || isNear(path))
    .sort((a, b) => Number(isSame(b.path)) - Number(isSame(a.path)) || compare(a.path, b.path))
    .slice(0, MAX.examples)
    .map(({ path }) => path);
}
