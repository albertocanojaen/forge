import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseConfig } from "../core/config.js";
import { type Environment, resolveEnvironment } from "../core/environment.js";
import { ExplainedError } from "../core/failure.js";
import { createGit } from "../github/git.js";
import { IMAGE, imageFolder } from "./image.js";

/** The versions in the image, read from its files. Nothing of it has to run for that. */
export function workerTools(image: string): { node: string; npm: string } {
  try {
    const header = readFileSync(join(image, "usr/local/include/node/node_version.h"), "utf8");
    const part = (name: string) =>
      z.string().parse(new RegExp(`#define NODE_${name}_VERSION (\\d+)`).exec(header)?.[1]);
    const npm = readFileSync(join(image, "usr/local/lib/node_modules/npm/package.json"), "utf8");
    return {
      node: [part("MAJOR"), part("MINOR"), part("PATCH")].join("."),
      npm: z.object({ version: z.string() }).parse(JSON.parse(npm)).version,
    };
  } catch {
    throw new ExplainedError(
      `The image of the worker is damaged. Delete ${image} and run \`forge local setup\`.`,
    );
  }
}

/** The environment for the tests of a commit. It reads only that commit, and no file of a checkout. */
export function environmentOf(input: {
  data: string;
  /** The Git folder that has the commit. */
  git: string;
  baseSha: string;
}): Environment {
  const { data, git: folder, baseSha } = input;
  const git = createGit(folder, "", "");
  const image = imageFolder(data);
  return resolveEnvironment({
    app: parseConfig(git.text(baseSha, "forge.yml")).app,
    rootFiles: git.files(baseSha).paths.filter((path) => !path.includes("/")),
    read: (path) => git.text(baseSha, path),
    worker: { image: IMAGE[process.arch] ?? "", ...workerTools(image) },
  });
}
