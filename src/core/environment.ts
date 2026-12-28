import { createHash } from "node:crypto";
import { z } from "zod";
import { allowsNode } from "./advice.js";
import type { Config } from "./config.js";
import { ExplainedError } from "./failure.js";
import { findManager, MANAGERS } from "./init.js";
import { withoutValues } from "./packages.js";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const environmentSchema = z.strictObject({
  version: z.literal(1),
  /** The files of the worker, by content. */
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  node: z.string(),
  manager: z.strictObject({ name: z.enum(["npm", "pnpm", "yarn", "bun"]), version: z.string() }),
  lockfile: z.strictObject({ path: z.string(), sha256 }),
  install: z.string(),
  test: z.string(),
  checks: z.array(z.string()),
});
/** All that decides what a test on this computer runs with. */
export type Environment = z.infer<typeof environmentSchema>;

/** One text for all of it. Two results are comparable only when it is the same. */
export const fingerprintOf = (environment: Environment): string =>
  createHash("sha256")
    .update(JSON.stringify(environmentSchema.parse(environment)))
    .digest("hex");

export type EnvironmentInput = {
  /** Of the base commit. What an agent changes is never read here. */
  app: Config["app"];
  /** The names in the root folder of the base commit. */
  rootFiles: string[];
  /** The text of a file there. */
  read: (path: string) => string | undefined;
  /** What the worker has. */
  worker: { image: string; node: string; npm: string };
};

/** Programs that projects use, and the worker does not have. */
const ABSENT = new Set([
  ...["docker", "docker-compose", "podman", "sudo", "apt", "apt-get", "brew", "git", "curl"],
  ...["wget", "make", "cmake", "gcc", "g++", "python", "python3", "pip", "pip3", "poetry", "uv"],
  ...["cargo", "go", "java", "mvn", "gradle", "ruby", "bundle", "php", "composer", "deno", "psql"],
]);
const packageSchema = z.object({
  packageManager: z.string().optional(),
  engines: z.object({ node: z.string().optional() }).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

/** The first word of each command in a line of shell. */
const programsIn = (line: string): string[] =>
  line
    .split(/&&|\|\||[;|\n(){}]/)
    .flatMap((part) => withoutValues(part.trim()).split(/\s+/)[0] || []);

/**
 * Finds what the tests of this project run with, before anything is installed. Throws with
 * everything that a person has to fix, and never takes another tool instead.
 */
export function resolveEnvironment(input: EnvironmentInput): Environment {
  const { app, rootFiles, read, worker } = input;
  const source = read("package.json");
  if (source === undefined) {
    throw unfit(["There is no package.json in the root folder. A local run knows only Node."]);
  }
  const parsed = packageSchema.safeParse(parse(source));
  if (!parsed.success) throw unfit(["package.json is not valid. Fix it."]);
  const { packageManager, engines, scripts = {} } = parsed.data;

  const problems: string[] = [];
  const range = engines?.node;
  if (range && allowsNode(range) === false) {
    problems.push(
      `engines.node in package.json is ${JSON.stringify(range)}, and Forge runs Node ${worker.node}, here and in CI. Allow it there.`,
    );
  }
  const commands = [app.install, app.test, ...app.checks];
  // A script of the project is a part of the command that calls it.
  const called = Object.entries(scripts).filter(([name]) =>
    commands.some((command) => new RegExp(`(^|\\s)(run )?${literal(name)}(?!\\S)`).test(command)),
  );
  for (const line of new Set([...commands, ...called.map(([, script]) => script)])) {
    const absent = [...new Set(programsIn(line).filter((name) => ABSENT.has(name)))];
    if (absent.length > 0) {
      problems.push(
        `The command ${JSON.stringify(line)} needs ${absent.join(", ")}, which the worker does not have. Use tools of Node, or run this project in CI.`,
      );
    }
    if (/\bplaywright(-core)? install\b/.test(line)) {
      problems.push(
        `The command ${JSON.stringify(line)} gets a browser, and the worker has none of the libraries that a browser needs. Run this project in CI.`,
      );
    }
  }

  let manager: ReturnType<typeof findManager> | undefined;
  try {
    manager = findManager(packageManager, { rootFiles, yarnLock: read("yarn.lock") });
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (!manager) throw unfit(problems);
  const { name } = manager;
  const lock = MANAGERS[name].locks.find((file) => rootFiles.includes(file));
  const content = lock && read(lock);
  if (!lock || content === undefined) {
    const others = Object.values(MANAGERS)
      .flatMap(({ locks }) => locks as readonly string[])
      .filter((file) => rootFiles.includes(file));
    problems.push(
      others.length > 0
        ? `packageManager in package.json says ${name}, and the only lock file is of another one: ${others.join(", ")}. Keep one of the two.`
        : `There is no lock file of ${name}. Commit ${MANAGERS[name].locks[0]}, so that every run installs the same.`,
    );
  }
  const used = (Object.keys(MANAGERS) as (typeof name)[]).filter((one) =>
    new RegExp(`(^|[\\s;&|])${one} (ci|i|install)(?!\\S)(?! (-g|--global))`).test(app.install),
  );
  if (used.length > 0 && !used.includes(name)) {
    problems.push(
      `app.install in forge.yml uses ${used.join(" and ")}, and the project uses ${name}. Change one of the two.`,
    );
  }
  // CI has the npm of Node too, whatever package.json says.
  const version = name === "npm" ? worker.npm : packageManager?.split("@")[1]?.split("+")[0];
  if (!version) {
    problems.push(
      `Nobody knows which version of ${name} to use. Set "packageManager" in package.json, such as "${name}@" and your full version.`,
    );
  }
  if (problems.length > 0 || !lock || content === undefined || !version) throw unfit(problems);
  return {
    ...{ version: 1, image: worker.image, node: worker.node, manager: { name, version } },
    lockfile: { path: lock, sha256: createHash("sha256").update(content).digest("hex") },
    ...{ install: app.install, test: app.test, checks: app.checks },
  };
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parse(source: string): unknown {
  try {
    return JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}

const unfit = (problems: string[]) =>
  new ExplainedError(
    `The tests of this project cannot run on this computer yet, and nothing was installed. Fix this on the base branch first:\n\n${problems.map((one) => `- ${one}`).join("\n")}`,
  );
