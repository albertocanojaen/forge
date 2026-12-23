import { posix } from "node:path";

/** One entry that differs between two commits. `mode` is the new git mode, "000000" when deleted. */
export type Change = { path: string; mode: string };
export type Link = { path: string; target: string };
export type Problem = { path: string; reason: string };

export type CheckInput = {
  changes: Change[];
  /** Every link of one commit. Check the old and the new commit, because a change affects both. */
  links: Link[];
  /** Every path of that commit. */
  files: string[];
  /** `guardrails.protected_paths` of the base commit. */
  patterns: string[];
};

const LINK = "120000";
const SUBMODULE = "160000";
const MAX_NAMES = 10_000;

/** Finds the changes that must not be published. Every doubt is a problem. */
export function findProblems({ changes, links, files, patterns }: CheckInput): Problem[] {
  const isProtected = protectedMatcher(patterns);
  const walks = walkLinks(links);

  const reasonFor = ({ path, mode }: Change): string | undefined => {
    if (isProtected(path)) return "is protected";
    if (mode === SUBMODULE) return "is a submodule, which Forge cannot change";
    const other = namesOf(path, walks).find(isProtected);
    if (other) return `is also ${quote(other)} through a link, and that path is protected`;
    if (mode !== LINK) return undefined;
    const walk = walks.find((walk) => walk.path === path);
    if (!walk) return undefined;
    const { end } = walk;
    if (end === undefined) return "is a link that Forge cannot follow inside this repo";
    const reached = [end, ...files.filter((file) => isInside(file, end))].find(isProtected);
    if (reached) return `is a link to ${quote(reached)}, and that path is protected`;
    return undefined;
  };
  return changes.flatMap((change) => {
    const reason = reasonFor(change);
    return reason ? [{ path: change.path, reason }] : [];
  });
}

/** Finds the names in a patch that git refuses, such as `a/../.github`, or that are protected. */
export function findBadNames(paths: string[], links: Link[], patterns: string[]): Problem[] {
  const isProtected = protectedMatcher(patterns);
  const targets = new Map(links.map(({ path, target }) => [path, target]));
  return paths.flatMap((path) => {
    if (path.split("/").some((part) => /^(\.{0,2}|\.git)$/i.test(part))) {
      return [{ path, reason: `is not a normal path (it means ${quote(posix.normalize(path))})` }];
    }
    if (isProtected(path)) return [{ path, reason: "is protected" }];
    const { end } = walkPath("", path, targets);
    if (end === undefined || !isProtected(end)) return [];
    return [{ path, reason: `is ${quote(end)} through a link, and that path is protected` }];
  });
}

/** Untrusted text as one line that is safe in a log and inside a Markdown code span. */
export function quote(text: string): string {
  const short = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  return JSON.stringify(short).replaceAll("`", "\\u0060");
}

/**
 * Patterns work like in .gitignore: `*`, `**` and `?`, a folder protects all that is in it, and
 * a name without a folder counts at any depth. Case is ignored, because some systems ignore it.
 */
export function protectedMatcher(patterns: string[]): (path: string) => boolean {
  const same = (text: string) => text.normalize("NFC").toLowerCase();
  const wildcards = new Map([
    ["**/", "(?:.*/)?"],
    ["**", ".*"],
    ["*", "[^/]*"],
    ["?", "[^/]"],
  ]);
  const expressions = patterns.map((pattern) => {
    const path = same(pattern).replace(/^\.\//, "/").replace(/\/+$/, "");
    const start = path.includes("/") ? "" : "(?:.*/)?";
    const body = path
      .replace(/^\/+/, "")
      .replace(/(\/\*\*)+$/, "")
      .split(/(\*\*\/|\*\*|\*|\?)/)
      .map((part) => wildcards.get(part) ?? part.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"))
      .join("");
    return new RegExp(`^${start}${body}(?:/.*)?$`, "s");
  });
  return (path) => expressions.some((expression) => expression.test(same(path)));
}

/** `visited` is every path on the way. `end` is `undefined` outside the repo or in a loop. */
type Walk = { path: string; visited: string[]; end: string | undefined };

function walkLinks(links: Link[]): Walk[] {
  const targets = new Map(links.map(({ path, target }) => [path, target]));
  return links.map(({ path, target }) => ({
    path,
    ...walkPath(posix.dirname(path), target, targets),
  }));
}

/** Follows a path part by part like the system does, so `a/..` is right when `a` is a link. */
function walkPath(folder: string, path: string, targets: Map<string, string>): Omit<Walk, "path"> {
  const at = folder.split("/").filter((part) => part && part !== ".");
  const todo = path.split("/").reverse();
  const visited: string[] = [];
  if (!path || path.startsWith("/")) return { visited, end: undefined };
  let hops = 0;
  for (let part = todo.pop(); part !== undefined; part = todo.pop()) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (at.pop() === undefined) return { visited, end: undefined };
      continue;
    }
    at.push(part);
    const current = at.join("/");
    visited.push(current);
    const target = targets.get(current);
    if (target === undefined) continue;
    hops += 1;
    if (!target || target.startsWith("/") || hops > 40) return { visited, end: undefined };
    at.pop();
    todo.push(...target.split("/").reverse());
  }
  return { visited, end: at.join("/") };
}

const isInside = (path: string, folder: string) => folder === "" || path.startsWith(`${folder}/`);

/** The other names that a path has through links, such as `CLAUDE.md` for `docs/rules.md`. */
function namesOf(path: string, walks: Walk[]): string[] {
  const names = new Set([path]);
  const queue: { name: string; used: Walk[] }[] = [{ name: path, used: [] }];
  for (const { name, used } of queue) {
    for (const walk of walks) {
      if (used.includes(walk)) continue;
      const { end, visited } = walk;
      let other: string;
      if (visited.some((step) => step === name || isInside(step, name))) other = walk.path;
      else if (end !== undefined && isInside(name, end)) {
        other = posix.join(walk.path, name.slice(end.length));
      } else continue;
      if (names.has(other)) continue;
      if (names.size >= MAX_NAMES) {
        throw new Error("The repo has too many links to check. Remove some and run again.");
      }
      names.add(other);
      queue.push({ name: other, used: [...used, walk] });
    }
  }
  return [...names];
}
