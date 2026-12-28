import { parse } from "yaml";
import { z } from "zod";
import { nameMatcher } from "./junit-paths.js";

/** A package in the repo, with the text of its `package.json`. */
export type PackageFacts = { folder: string; packageJson: string };

/** How to look for packages without a checkout or in one. A missing folder or file gives nothing. */
export type PackageReader = {
  folders: (folder: string) => Promise<string[]>;
  text: (path: string) => Promise<string | undefined>;
};

/** More packages than this are not looked at, because each one is a question to GitHub. */
const MOST = 100;
const listSchema = z.array(z.string());
const rootSchema = z.object({
  workspaces: z.union([listSchema, z.object({ packages: listSchema })]).optional(),
});

/** Finds the packages that `pnpm-workspace.yaml` or `workspaces` in `package.json` names. */
export async function findPackages(
  { packageJson, pnpmWorkspace }: { packageJson: string; pnpmWorkspace?: string | undefined },
  { folders, text }: PackageReader,
): Promise<PackageFacts[]> {
  const patterns = patternsOf(packageJson, pnpmWorkspace);
  const places = patterns
    .filter((pattern) => !pattern.startsWith("!"))
    .map((pattern) => pattern.replace(/^\.\//, "").replace(/\/+$/, "").split("/"));
  const found = new Set<string>();
  for (const names of places) {
    // Only normal names, and a "*" at the end. Others are rare, and a person can add them.
    const last = names.at(-1) ?? "";
    const parent = names.slice(0, -1);
    if ([...parent, last].some((name) => !name || name === "." || name === "..")) continue;
    if (parent.some((name) => name.includes("*")) || last.includes("**")) continue;
    if (!last.includes("*")) found.add(names.join("/"));
    else {
      for (const name of (await folders(parent.join("/"))).filter(nameMatcher(last)))
        found.add([...parent, name].join("/"));
    }
  }
  const left = patterns.flatMap((pattern) => (pattern.startsWith("!") ? [pattern.slice(1)] : []));
  const kept = [...found].filter((folder) => !left.includes(folder)).sort();
  const read = await Promise.all(
    kept.slice(0, MOST).map(async (folder) => ({
      folder,
      packageJson: await text(`${folder}/package.json`),
    })),
  );
  return read.flatMap(({ folder, packageJson: source }) =>
    source === undefined ? [] : [{ folder, packageJson: source }],
  );
}

function patternsOf(packageJson: string, pnpmWorkspace: string | undefined): string[] {
  try {
    if (pnpmWorkspace !== undefined) {
      return z.object({ packages: listSchema }).parse(parse(pnpmWorkspace)).packages;
    }
    const { workspaces = [] } = rootSchema.parse(JSON.parse(packageJson.replace(/^\uFEFF/, "")));
    return Array.isArray(workspaces) ? workspaces : workspaces.packages;
  } catch {
    // A wrong file is the business of the package manager. The setup then knows no packages.
    return [];
  }
}

const usedSchema = z.object({
  dependencies: z.record(z.string(), z.unknown()).default({}),
  devDependencies: z.record(z.string(), z.unknown()).default({}),
});

/** Each npm package that a repo uses, with the first folder that names it. */
export function usedPackages(packages: PackageFacts[]): Map<string, string> {
  const used = new Map<string, string>();
  for (const { folder, packageJson } of packages) {
    let names: string[] = [];
    try {
      const { dependencies, devDependencies } = usedSchema.parse(
        JSON.parse(packageJson.replace(/^\uFEFF/, "")),
      );
      names = Object.keys({ ...dependencies, ...devDependencies });
    } catch {
      // A wrong file is the business of the package manager.
    }
    for (const name of names) if (!used.has(name)) used.set(name, folder);
  }
  return used;
}

export type PackageFit = { name: string; folder: string };

/** The first of these packages that the repo uses. */
export function fitOf(names: string[], used: Map<string, string>): PackageFit | undefined {
  const name = names.find((one) => used.has(one));
  return name === undefined ? undefined : { name, folder: used.get(name) ?? "" };
}

export type PackageTests =
  /** Has a script "test" that starts the test runner of Node. */
  | { folder: string; kind: "node"; several: boolean }
  /** Has other tests. `tool` is what Forge knows of it. */
  | { folder: string; kind: "other"; tool: "vitest" | "playwright" | "jest" | undefined };

const scriptSchema = z.object({ scripts: z.object({ test: z.string().optional() }).optional() });

/** What the script "test" of each package does. Packages without tests are left out. */
export function testsOf(packages: PackageFacts[]): PackageTests[] {
  return packages.flatMap(({ folder, packageJson }): PackageTests[] => {
    let script = "";
    try {
      script = scriptSchema.parse(JSON.parse(packageJson)).scripts?.test?.trim() ?? "";
    } catch {
      return [];
    }
    // Such as `echo "No tests"`, or what `npm init` writes.
    if (!script || /^(echo\b[^&|;]*(&& *exit \d+)?|exit \d+|true)$/.test(script)) return [];
    const parts = script.split("&&").map((part) => withoutValues(part.trim()));
    const own = parts.filter((part) => NODE_TEST.test(part)).length;
    const safe =
      !script.includes("NODE_OPTIONS=") &&
      parts.every((part) => !/[|;&<>`$()#]|^(cd|pushd)\s|--(watch|test-reporter)/.test(part));
    const [tool] = /\b(vitest|playwright|jest)\b/.exec(script) ?? [];
    if (own > 0 && safe && !tool) return [{ folder, kind: "node", several: own > 1 }];
    return [{ folder, kind: "other", tool: tool as "vitest" | "playwright" | "jest" | undefined }];
  });
}

const NODE_TEST =
  /^(node|tsx)( (--import|--require|-r|--loader|--tsconfig|--conditions|-C) \S+| -\S+)*? --test(?!\S)/;

/** A command without the values before it, such as `A=1 B=${B:-x} node`. */
export const withoutValues = (command: string) =>
  command.replace(/^((cross-env|[A-Za-z_]\w*=[^\s"'`()]*)\s+)*/, "");
