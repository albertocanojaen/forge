/** What a "*" stands for in a path: any name, but no hidden one and no installed package. */
export function nameMatcher(pattern: string): (name: string) => boolean {
  const parts = pattern.split(/\*+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"));
  const expression = new RegExp(`^${parts.join(".*")}$`, "s");
  return (name) => !name.startsWith(".") && name !== "node_modules" && expression.test(name);
}

/** Writes "{a,b}/x" as "a/x" and "b/x". */
export function expandBraces(path: string): string[] {
  const [all, options] = /\{([^{}]*)\}/.exec(path) ?? [];
  if (all === undefined || options === undefined) return [path];
  return options.split(",").flatMap((option) => expandBraces(path.replace(all, () => option)));
}

/** Why `app.junit` cannot have this path, or `undefined` when it can. */
export function junitPathProblem(path: string): string | undefined {
  if (/[{}]/.test(path.replace(/\{[^{}]*,[^{}]*\}/g, ""))) {
    return 'write "{a,b}" with a comma and without another "{" in it';
  }
  // The braces can join parts of a name, such as "{.,a}./x".
  const names = expandBraces(path).map((one) => one.split("/"));
  if (names.flat().some((name) => name.includes("**"))) {
    return 'use one "*" for each folder instead of "**"';
  }
  // Every "*" more makes it much slower to compare a long name.
  if (names.flat().some((name) => name.split("*").length > 3)) {
    return 'use at most two "*" in one name';
  }
  if (names.some((one) => one.includes("..") && one.some((name) => name.includes("*")))) {
    return 'a path with "*" cannot have ".."';
  }
  return undefined;
}
