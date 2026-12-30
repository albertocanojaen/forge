import { z } from "zod";
import type { PackageFacts } from "./packages.js";

/** Files that say which packages a repo uses. Forge updates the lockfile when one changes. */
export const isPackageFile = (path: string) =>
  /(^|\/)package\.json$|^pnpm-workspace\.yaml$/.test(path);

/** A package that a story added, or takes in another version. Names and versions are untrusted. */
export const newPackageSchema = z.strictObject({
  name: z.string().min(1).max(214),
  version: z.string().max(200),
  /** Of the `package.json` that asks for it, "" for the root. */
  folder: z.string().max(500),
  /** The version from before the story, when the repo had it there. */
  before: z.string().max(200).optional(),
});
export type NewPackage = z.infer<typeof newPackageSchema>;
export const MAX_NEW_PACKAGES = 100;

const some = z.record(z.string(), z.string()).optional().catch(undefined);
const usedSchema = z.object({
  dependencies: some,
  devDependencies: some,
  optionalDependencies: some,
  peerDependencies: some,
});

function packagesOf(source: string | undefined): Map<string, string> {
  try {
    const all = usedSchema.parse(JSON.parse((source ?? "{}").replace(/^\uFEFF/, "")));
    return new Map(Object.values(all).flatMap((some) => Object.entries(some ?? {})));
  } catch {
    // A wrong file is the business of the package manager.
    return new Map();
  }
}

/** What is new in these `package.json` files. Packages of the repo itself are left out. */
export function newPackages(before: PackageFacts[], after: PackageFacts[]): NewPackage[] {
  const old = new Map(
    before.map(({ folder, packageJson }) => [folder, packagesOf(packageJson)] as const),
  );
  return after
    .flatMap(({ folder, packageJson }) =>
      [...packagesOf(packageJson)].flatMap(([name, version]): NewPackage[] => {
        const had = old.get(folder)?.get(name);
        if (had === version || /^(workspace|link|file|portal):/.test(version)) return [];
        const found = { name, version, folder, ...(had !== undefined && { before: had }) };
        return newPackageSchema.safeParse(found).success ? [found] : [];
      }),
    )
    .slice(0, MAX_NEW_PACKAGES);
}

const LOCK: [install: RegExp, lock: string][] = [
  [/\bpnpm (install|i)\b/, "pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts"],
  [/\bnpm (ci|clean-install)\b/, "npm install --package-lock-only --ignore-scripts"],
  [/\byarn install\b.*--immutable\b/, "yarn install --mode=update-lockfile"],
  // The first version of Yarn cannot leave out the packages themselves.
  [/\byarn install\b/, "yarn install --ignore-scripts"],
  [/\bbun (install|i)\b/, "bun install --lockfile-only --ignore-scripts"],
];

/**
 * The command that updates the lockfile, made from `app.install`. What comes before the install,
 * such as getting the package manager, stays. `undefined` when Forge does not know the command.
 */
export function lockCommand(install: string): string | undefined {
  const steps = install.split("&&").map((step) => step.trim());
  for (const [at, step] of steps.entries()) {
    const known = LOCK.find(([pattern]) => pattern.test(step));
    if (known) return [...steps.slice(0, at), known[1]].join(" && ");
  }
  return undefined;
}
