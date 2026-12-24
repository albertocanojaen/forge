import type { Config } from "./config.js";
import { expandBraces, nameMatcher } from "./junit-paths.js";
import { type PackageFacts, testsOf } from "./packages.js";

/** The JUnit files that the test command writes in a package, but that `app.junit` does not name. */
export function missingJunit({ test, junit }: Config["app"], packages: PackageFacts[]): string[] {
  // Only the command of `forge init`. For another one, nobody knows where the files are.
  if (!test.includes("--test-reporter-destination=junit.xml")) return [];
  const listed = [junit].flat().flatMap(expandBraces);
  return testsOf(packages).flatMap(({ folder, kind }) => {
    const path = `${folder}/junit.xml`;
    return kind !== "node" || listed.some((one) => covers(one, path)) ? [] : [path];
  });
}

function covers(pattern: string, path: string): boolean {
  const parts = pattern.replace(/^\.\//, "").split("/");
  const names = path.split("/");
  return (
    parts.length === names.length &&
    parts.every((part, i) => part === names[i] || nameMatcher(part)(names[i] ?? ""))
  );
}

/** The version that a run of Forge uses. */
const NODE = 24;

/** If `engines.node` accepts some version of Node 24. `undefined` when Forge cannot tell. */
export function allowsNode(range: string): boolean | undefined {
  const answers = range.split("||").map((part) => {
    // Such as "20 - 26".
    if (/\s-\s/.test(part)) return undefined;
    const all = part
      .trim()
      .replace(/([<>=^~])\s+/g, "$1")
      .split(/\s+/)
      .map(allowsOne);
    return all.includes(false) ? false : all.includes(undefined) ? undefined : true;
  });
  return answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;
}

function allowsOne(one: string): boolean | undefined {
  if (/^[*xX]?$/.test(one)) return true;
  const match = /^(>=|<=|>|<|\^|~|=)?v?(\d+)((?:\.(?:\d+|[xX*]))*)$/.exec(one);
  if (!match) return undefined;
  const [, sign = "", first, rest = ""] = match;
  const major = Number(first);
  if (sign === ">=") return NODE >= major;
  if (sign === "<=") return NODE <= major;
  if (sign === ">") return rest ? NODE >= major : NODE > major;
  // "<24.0.0" has no version of 24, and "<24.5" has some.
  if (sign === "<") return NODE < major || (NODE === major && /[1-9]/.test(rest));
  return NODE === major;
}
