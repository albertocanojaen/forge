import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Environment } from "../core/environment.js";

/** All repos of this computer together. */
const MOST_BYTES = 5_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1_000;
const MANIFEST = "manifest.json";

const manifestSchema = z.strictObject({
  version: z.literal(1),
  key: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().nonnegative(),
  files: z.array(
    z.strictObject({
      path: z
        .string()
        .refine((path) => path.split("/").every((part) => !["", ".", ".."].includes(part))),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      runs: z.boolean(),
    }),
  ),
});
const sha = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");

/** What each manager keeps in its home, and how it gets everything without running a script. */
const MANAGERS = {
  npm: {
    folders: [".npm/_cacache"],
    fill: "npm ci --ignore-scripts --no-audit --no-fund",
    env: {},
  },
  pnpm: {
    folders: [".local/share/pnpm/store", ".cache/node/corepack"],
    fill: "pnpm fetch --ignore-scripts --ignore-pnpmfile",
    // Without this, the store is next to the project, because that is another mount.
    env: storeAt("/home/worker/.local/share/pnpm/store"),
  },
} as const;
function storeAt(folder: string) {
  return { npm_config_store_dir: folder, pnpm_config_store_dir: folder };
}
/** Yarn and Bun install as before. */
export const cacheOf = ({ name }: Environment["manager"]) =>
  name === "npm" || name === "pnpm" ? MANAGERS[name] : undefined;

/** Another repo, tool, lock file or setting of the manager is another entry. */
export const cacheKey = (input: {
  repo: string;
  tools: Environment;
  /** The files of the base commit that change what an install gets. */
  settings: (string | undefined)[];
}): string => {
  const { repo, tools, settings } = input;
  const { image, node, manager, lockfile } = tools;
  return sha(JSON.stringify([1, repo.toLowerCase(), image, node, manager, lockfile, settings]));
};

/** Only a lock file that names packages is worth a download before the install. */
export const hasPackages = (lockfile: string) => /[{"\s]integrity"?:/.test(lockfile);

/**
 * The packages of earlier installs. Only Forge reads and writes here: a worker gets a copy in its own
 * home, and every file is compared with what Forge wrote down.
 */
export function createCache({ data, most = MOST_BYTES }: { data: string; most?: number }) {
  const root = join(data, "cache");
  const placeOf = (key: string) => join(root, key);
  const drop = (folder: string) => rmSync(folder, { recursive: true, force: true });

  /** Deletes what nobody used for the longest time, until the rest fits. */
  function prune(): void {
    const entries = readdirSync(root).flatMap((name) => {
      const folder = join(root, name);
      try {
        const file = join(folder, MANIFEST);
        const { bytes } = manifestSchema.parse(JSON.parse(readFileSync(file, "utf8")));
        if (!name.startsWith("new-")) return [{ folder, bytes, used: statSync(file).mtimeMs }];
      } catch {
        // It is not complete.
      }
      // Another run can write it at this moment.
      if (Date.now() - statSync(folder).mtimeMs > DAY_MS || !name.startsWith("new-")) drop(folder);
      return [];
    });
    let total = 0;
    for (const { folder, bytes } of entries.sort((a, b) => b.used - a.used)) {
      total += bytes;
      if (total > most) drop(folder);
    }
  }

  return {
    has: (key: string): boolean => {
      try {
        return statSync(join(placeOf(key), MANIFEST)).isFile();
      } catch {
        return false;
      }
    },
    /** Copies an entry into a new home. An entry that is not as Forge wrote it is deleted. */
    async restore(key: string, home: string, folders: readonly string[]): Promise<boolean> {
      const place = placeOf(key);
      try {
        const manifest = join(place, MANIFEST);
        const found = manifestSchema.parse(JSON.parse(await readFile(manifest, "utf8")));
        if (found.key !== key) throw new Error("It is another entry.");
        for (const { path, sha256, runs } of found.files) {
          if (!folders.some((folder) => path.startsWith(`${folder}/`))) throw new Error(path);
          const from = join(place, "files", path);
          if (!lstatSync(from).isFile()) throw new Error(path);
          const content = await readFile(from);
          if (sha(content) !== sha256) throw new Error(path);
          await mkdir(dirname(join(home, path)), { recursive: true });
          await writeFile(join(home, path), content, { flag: "wx", mode: runs ? 0o755 : 0o644 });
        }
        const now = new Date();
        await utimes(manifest, now, now);
        return true;
      } catch {
        drop(place);
        for (const folder of folders) drop(join(home, folder));
        return false;
      }
    },
    /** Keeps the packages in the home of a worker that ran no code of a package. */
    async save(key: string, home: string, folders: readonly string[]): Promise<void> {
      const next = join(root, `new-${randomUUID()}`);
      try {
        await mkdir(join(next, "files"), { recursive: true, mode: 0o700 });
        const files: z.infer<typeof manifestSchema>["files"] = [];
        let bytes = 0;
        const walk = async (folder: string): Promise<void> => {
          for (const one of await readdir(join(home, folder), { withFileTypes: true })) {
            const path = `${folder}/${one.name}`;
            if (one.isDirectory()) await walk(path);
            // A link could lead out of the home, and no manager needs one here.
            if (!one.isFile()) continue;
            const from = join(home, path);
            const { size, mode } = lstatSync(from);
            bytes += size;
            if (bytes > most) throw new Error("It is larger than the whole cache.");
            const content = await readFile(from);
            await mkdir(dirname(join(next, "files", path)), { recursive: true });
            await writeFile(join(next, "files", path), content);
            files.push({ path, sha256: sha(content), runs: (mode & 0o100) !== 0 });
          }
        };
        for (const folder of folders) {
          // Corepack has nothing there when the image has the right version.
          await walk(folder).catch((error: unknown) => {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
              throw error;
          });
        }
        if (files.length === 0) return;
        const manifest = { version: 1, key, bytes, files };
        await writeFile(join(next, MANIFEST), JSON.stringify(manifest));
        drop(placeOf(key));
        renameSync(next, placeOf(key));
      } finally {
        drop(next);
        prune();
      }
    },
  };
}
