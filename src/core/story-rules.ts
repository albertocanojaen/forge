import { posix } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Brief } from "./brief.js";
import { CHOICE_FILE, LOCK_FILE, parseLock, type ReadFile } from "./harness.js";
import type { Kind } from "./kind.js";

export type StoryRules = {
  rules: { name: string; text: string }[];
  /** The names of those that did not fit in the size limit. */
  leftOut: string[];
};

/** About 2,000 tokens. The rules cost in every turn of the agent, like the brief. */
export const MAX_RULES = 8_000;
/** A harness has the same rules for each program of a person, so those of one are enough. */
const PLACES = [
  { rule: /^\.claude\/rules\/([\w.-]+)\.md$/, skills: ".claude/skills" },
  { rule: /^\.github\/instructions\/([\w.-]+)\.instructions\.md$/, skills: ".github/skills" },
  { rule: /^\.opencode\/rules\/([\w.-]+)\.md$/, skills: ".opencode/skills" },
];

/** What the harness of a repo says about a story, or `undefined` when it has none. */
export function rulesFor(input: {
  kind: Kind;
  brief: Brief | undefined;
  /** From the base commit, because an agent can change these files. */
  readFile: ReadFile;
}): StoryRules | undefined {
  const { kind, brief, readFile } = input;
  const source = readFile(LOCK_FILE);
  if (readFile(CHOICE_FILE) === undefined || source === undefined) return undefined;
  const paths = parseLock(source).files.map(({ path }) => path);
  const place = PLACES.find(({ rule }) => paths.some((path) => rule.test(path)));
  const skills = (place ? [place] : PLACES).map((one) => one.skills);

  // A bug without a skill of its own is still a story to build.
  const names = kind === "bug" ? ["fix-bug", "build-story"] : ["build-story"];
  const skill = names
    .flatMap((name) => skills.map((folder) => ({ name, path: `${folder}/${name}/SKILL.md` })))
    .flatMap(({ name, path }) => {
      const text = paths.includes(path) ? readFile(path) : undefined;
      return text === undefined ? [] : { name, text: withoutResult(split(text).text) };
    })[0];

  const about = filesOf(brief);
  const found = paths.flatMap((path) => {
    const name = place?.rule.exec(path)?.[1];
    const text = name && readFile(path);
    if (!name || !text) return [];
    const rule = split(text);
    const fits = about.filter((file) => rule.globs.some((glob) => posix.matchesGlob(file, glob)));
    const isForAll = rule.globs.length === 0 || rule.globs.includes("**");
    const score = isForAll ? Number.POSITIVE_INFINITY : fits.length;
    return score > 0 ? { name, text: rule.text, score } : [];
  });
  // Those for all files first, then the skill, and then the ones for the most files. When two are
  // for as many, the shorter one is first, because then more of them fit.
  const isGeneral = ({ score }: { score: number }) => score === Number.POSITIVE_INFINITY;
  const some = found
    .filter((one) => !isGeneral(one))
    .sort((a, b) => b.score - a.score || a.text.length - b.text.length);

  const result: StoryRules = { rules: [], leftOut: [] };
  let size = 0;
  for (const { name, text } of [...found.filter(isGeneral), ...(skill ? [skill] : []), ...some]) {
    // A rule without its end could say something else.
    if (size + text.length > MAX_RULES) {
      result.leftOut.push(name);
    } else {
      size += text.length;
      result.rules.push({ name, text });
    }
  }
  return result;
}

/** The agent writes tests in every story, so the rules for tests always fit. */
const filesOf = (brief: Brief | undefined) => [
  "story.test.x",
  ...(brief?.files.flatMap(({ path, test }) => [path, test ?? []].flat()) ?? []),
  ...(brief?.examples ?? []),
];

const globs = z.union([z.array(z.string()), z.string().transform((text) => text.split(","))]);
const headSchema = z.object({ paths: globs.optional(), applyTo: globs.optional() });

/** A rule names its files in the head, or in its first line for OpenCode. */
function split(source: string): { globs: string[]; text: string } {
  const all = source.replaceAll("\r\n", "\n");
  const [head = "", yaml = ""] = /^---\n(.*?)\n---\n/s.exec(all) ?? [];
  const { paths, applyTo } = headSchema.parse((yaml && parse(yaml)) || {});
  const rest = all.slice(head.length).trim();
  const [line = ""] = /^This counts only for files like .*\n/.exec(rest) ?? [];
  const inLine = [...line.matchAll(/`([^`]+)`/g)].flatMap(([, glob = ""]) => glob);
  return {
    globs: [...(paths ?? []), ...(applyTo ?? []), ...inLine].map((glob) => glob.trim()),
    text: rest.slice(line.length).trim(),
  };
}

/** A skill ends with a file for a person to check, and a run has a proof of its own instead. */
const withoutResult = (text: string) =>
  text
    .split(/^(?=## )/m)
    .filter((part) => !/^## (?:Input|Output)\b/.test(part))
    .join("")
    .trim();
