import { posix } from "node:path";

/** One entry that differs between two commits. `mode` is the new git mode, "000000" when deleted. */
export type Change = { path: string; mode: string };
export type Link = { path: string; target: string };
export type Problem = { path: string; reason: string };

export type CheckInput = {
  changes: Change[];
  /** Every link in the commits that matter. */
  links: Link[];
  /** Every path of the new commit. */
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
  const targets = links.map(resolveTarget);

  const reasonFor = ({ path, mode }: Change): string | undefined => {
    if (isProtected(path)) return "is protected";
    if (mode === SUBMODULE) return "is a submodule, which Forge cannot change";
    const other = namesOf(path, targets).find(isProtected);
    if (other) return `is also ${quote(other)} through a link, and that path is protected`;
    if (mode !== LINK) return undefined;
    for (const link of targets.filter((link) => link.path === path)) {
      const end = link.isClear ? followLinks(link.target, targets) : undefined;
      if (end === undefined) return "is a link that Forge cannot follow inside this repo";
      const reached = [end, ...files.filter((file) => isInside(file, end))].find(isProtected);
      if (reached) return `is a link to ${quote(reached)}, and that path is protected`;
    }
    return undefined;
  };
  return changes.flatMap((change) => {
    const reason = reasonFor(change);
    return reason ? [{ path: change.path, reason }] : [];
  });
}

/** Finds the paths that git refuses, such as `a/../.github`, or that are protected by name. */
export function findBadNames(paths: string[], patterns: string[]): Problem[] {
  const isProtected = protectedMatcher(patterns);
  return paths.flatMap((path) => {
    if (path.split("/").some((part) => /^(\.{0,2}|\.git)$/i.test(part))) {
      return [{ path, reason: `is not a normal path (it means ${quote(posix.normalize(path))})` }];
    }
    return isProtected(path) ? [{ path, reason: "is protected" }] : [];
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
function protectedMatcher(patterns: string[]): (path: string) => boolean {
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

/** `target` is a path from the root of the repo; "" is the root itself. */
type Target = { path: string; target: string; isClear: boolean };

function resolveTarget({ path, target }: Link): Target {
  const full = posix.join(posix.dirname(path), target).replace(/\/$/, "");
  const parts = target.split("/");
  const isClear =
    target !== "" &&
    !target.startsWith("/") &&
    full.split("/")[0] !== ".." &&
    // `a/..` is not always the current folder, because `a` can be a link.
    parts.slice(0, Math.max(0, parts.lastIndexOf(".."))).every((part) => /^\.\.?$/.test(part));
  return { path, target: full === "." ? "" : full, isClear };
}

const isInside = (path: string, folder: string) => folder === "" || path.startsWith(`${folder}/`);

/** The other names that a path has through links, such as `CLAUDE.md` for `docs/rules.md`. */
function namesOf(path: string, links: Target[]): string[] {
  const names = new Set([path]);
  const queue: { name: string; used: Target[] }[] = [{ name: path, used: [] }];
  for (const { name, used } of queue) {
    for (const link of links) {
      if (used.includes(link)) continue;
      let other: string;
      if (name === link.target || isInside(link.target, name)) other = link.path;
      else if (isInside(name, link.target)) {
        other = posix.join(link.path, name.slice(link.target.length));
      } else continue;
      if (names.has(other)) continue;
      if (names.size >= MAX_NAMES) {
        throw new Error("The repo has too many links to check. Remove some and run again.");
      }
      names.add(other);
      queue.push({ name: other, used: [...used, link] });
    }
  }
  return [...names];
}

/** Follows links in any part of a path. `undefined` when it leaves the repo or never ends. */
function followLinks(path: string, links: Target[]): string | undefined {
  let current = path;
  for (let hops = 0; hops < 40; hops += 1) {
    const link = links.find(({ path }) => path === current || isInside(current, path));
    if (!link) return current;
    if (!link.isClear) return undefined;
    current = posix.join(link.target, current.slice(link.path.length)).replace(/^\/|^\.$/, "");
  }
  return undefined;
}
