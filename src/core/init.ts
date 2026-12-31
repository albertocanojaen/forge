import { parse, stringify } from "yaml";
import { z } from "zod";
import { type Config, ConfigError, parseConfig } from "./config.js";
import { updateConfig } from "./edit-config.js";
import { BLOCKED_LABEL } from "./failure.js";
import { READY_LABEL } from "./gate.js";
import { type PackageFacts, testsOf, withoutValues } from "./packages.js";

const FORGE_REPO = "albertocanojaen/forge";
const JUNIT = "reports/junit.xml";

/** The files that Forge needs in a repo. */
export const INIT_PATHS = {
  workflow: ".github/workflows/forge.yml",
  config: "forge.yml",
  story: ".github/ISSUE_TEMPLATE/story.md",
} as const;
/** Only in a repo that wants CI to test what a person publishes from a computer. */
export const VERIFY_WORKFLOW = ".github/workflows/forge-verify.yml";
/** Only in a repo with restrictions. */
export const RESTRICTIONS_WORKFLOW = ".github/workflows/restrictions.yml";

export type RepoFacts = {
  /** The text of `package.json`. */
  packageJson: string;
  /** The names in the root folder. */
  rootFiles: string[];
  /** The text of `yarn.lock`, because Yarn 1 needs another command than later versions. */
  yarnLock?: string | undefined;
  /** The packages in the repo, when it has several. */
  packages?: PackageFacts[];
  /** The text of the workflow that is there already. */
  workflow?: string | undefined;
  /** The text of the `forge.yml` that is there already. */
  config?: string | undefined;
  /** The text of the workflow for the restrictions. */
  restrictions?: string | undefined;
};

export type InitPlan = {
  /** What was found in the repo. */
  found: string[];
  files: { path: string; content: string }[];
  /** The commands of `forge.yml`. */
  app: Config["app"];
  /** What a person still has to do: first for this repo, then for every repo. */
  todo: string[];
};

const packageSchema = z.object({
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

export const MANAGERS = {
  npm: { locks: ["package-lock.json", "npm-shrinkwrap.json"], test: "npm test", args: " --" },
  // Before version 10, `pnpm test` reads the added flags itself.
  pnpm: { locks: ["pnpm-lock.yaml"], test: "pnpm run test", args: "" },
  yarn: { locks: ["yarn.lock"], test: "yarn test", args: "" },
  // `bun test` is another program than the script `test`.
  bun: { locks: ["bun.lock", "bun.lockb"], test: "bun run test", args: "" },
} as const;
type Manager = keyof typeof MANAGERS;
/** The scripts that a CI often runs next to the tests. */
const CHECKS = ["lint", "typecheck", "build"];
const EXEC = { npm: "npx", pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" } as const;
const ADD = {
  npm: "npm install --save-dev",
  pnpm: "pnpm add --save-dev",
  yarn: "yarn add --dev",
  bun: "bun add --dev",
} as const;

/** For the test runner of Node. It goes through the environment, so it also gets to a script. */
const nodeOptions = (file: string) =>
  `NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=${file}" `;

/** How each test tool writes a JUnit file without a change to its own config. */
const TOOLS = {
  Vitest: {
    package: "vitest",
    command: "vitest run",
    script: /^vitest(?! (bench|dev|watch)\b)(?!\S)(?!.* -w(?!\S))/,
    env: "",
    // A full path, because Vitest starts from its own root, which can be another folder.
    flags: `--reporter=default --reporter=junit --outputFile.junit="$PWD/${JUNIT}"`,
  },
  Playwright: {
    package: "@playwright/test",
    command: "playwright test",
    script: /^playwright test(?!\S)/,
    env: `PLAYWRIGHT_JUNIT_OUTPUT_FILE=${JUNIT} `,
    flags: "--reporter=list,junit",
  },
  Jest: {
    package: "jest",
    command: "jest",
    script: /^jest(?!\S)/,
    env: `JEST_JUNIT_OUTPUT_FILE=${JUNIT} `,
    flags: "--reporters=default --reporters=jest-junit",
  },
  "Node test runner": {
    // Part of Node, so a script is the only sign of it.
    package: "",
    command: "node --test",
    // A script with its own reporters or NODE_OPTIONS would not work together with ours.
    script:
      /^(node|tsx)( (--import|--require|-r|--loader|--tsconfig|--conditions|-C) \S+| -\S+)*? --test(?!\S)(?!.* --test-reporter)/,
    // Node does not make the folder.
    env: `mkdir -p reports && ${nodeOptions(JUNIT)}`,
    flags: "",
  },
} as const;
type Tool = keyof typeof TOOLS;
const TOOL_NAMES = Object.keys(TOOLS) as Tool[];

/** Decides what `forge init` writes. It reads and writes nothing itself. */
export function planInit(options: {
  facts: RepoFacts;
  commit: string;
  story: string;
  /** Where the work happens, when that is not the default branch. */
  baseBranch?: string | undefined;
  /** With the workflow that only verifies. */
  verify?: boolean;
}): InitPlan {
  const { facts, commit, story, baseBranch, verify } = options;
  // The Forge repo uses SHA-256, so 40 characters would be a shortened id, which can be ambiguous.
  if (!/^[0-9a-f]{64}$/.test(commit)) {
    throw new Error(
      `This build of Forge does not know its commit, so the workflow cannot name a fixed version. Install a release, or run "forge init --commit SHA" with a full commit id (64 characters) from the main branch of https://github.com/${FORGE_REPO}.`,
    );
  }
  if (isShared(facts.workflow ?? "")) {
    throw new Error(
      `${INIT_PATHS.workflow} has "workflow_call", so other repos can run it, and the workflow of Forge would break them. Nothing was changed. This is the repo of Forge itself, or a copy of it. In any other repo, give that file another name and run again.`,
    );
  }
  const project = readPackage(facts.packageJson);
  const manager = findManager(project.packageManager, facts);
  const tests =
    findPackageTests(project.scripts.test, manager.name, facts.packages ?? []) ??
    findTests(project, manager.name);
  const checks = CHECKS.flatMap((name) => {
    const script = project.scripts[name];
    // One that watches the files never ends.
    return script?.trim() && !/ (--watch|-w)(?!\S)/.test(script)
      ? `${manager.name} run ${name}`
      : [];
  });
  // One that only looks changes nothing.
  const format =
    project.scripts.format?.trim() && !/ (--check|-c|--watch|-w)(?!\S)/.test(project.scripts.format)
      ? `${manager.name} run format`
      : undefined;
  const config = {
    version: 1,
    ...(baseBranch && { base_branch: baseBranch }),
    app: {
      install: manager.install + tests.install,
      test: tests.command,
      ...(checks.length > 0 && { checks }),
      ...(format && { format }),
      junit: tests.junit ?? JUNIT,
    },
  };
  const fresh = `# Settings of Forge. All keys: https://github.com/${FORGE_REPO}/blob/${commit}/docs/MVP.md#configuration\n${stringify(config, { lineWidth: 0 })}`;
  let kept: string | undefined;
  let problem: string | undefined;
  try {
    // An empty file has nothing to keep.
    if (facts.config?.trim()) {
      kept = updateConfig(facts.config, { commit, app: config.app, baseBranch });
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    problem = error.message;
  }
  const settings = kept ?? fresh;
  // Its commands were chosen before, so what was found now is no advice for them.
  const hasCommands = kept !== undefined && parse(facts.config ?? "")?.app !== undefined;
  const restrictions = facts.restrictions?.replace(OWN_CHECK, `$1${commit}`);
  return {
    found: [manager.found, tests.found],
    app: parseConfig(settings).app,
    files: [
      { path: INIT_PATHS.workflow, content: workflow(commit) },
      ...(problem ? [] : [{ path: INIT_PATHS.config, content: settings }]),
      { path: INIT_PATHS.story, content: story },
      ...(verify ? [{ path: VERIFY_WORKFLOW, content: verifyWorkflow(commit) }] : []),
      ...(restrictions !== undefined && OWN_CHECK.test(restrictions)
        ? [{ path: RESTRICTIONS_WORKFLOW, content: restrictions }]
        : []),
    ],
    todo: [
      ...manager.todo,
      ...(problem ? [`${problem}\n   Forge did not change this file.`] : []),
      ...(hasCommands ? [] : tests.todo),
      ...(checks.length > 0 && !hasCommands
        ? [
            `Try these once: ${checks.join(", ")}. Forge runs them after the tests of each story. Remove those from app.checks in forge.yml that fail now or need a secret, or the agent is paid to solve that.`,
          ]
        : []),
      ...(format && hasCommands && !parseConfig(settings).app.format
        ? [
            `Add this line under "app" in forge.yml, so that Forge formats what the agent changed and no model is paid for that: "format: ${format}". Do it in the same pull request as the workflow, because an older Forge stops at this line.`,
          ]
        : []),
      ...STEPS,
    ],
  };
}

export function readPackage(source: string) {
  let json: unknown;
  try {
    json = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("package.json is not valid JSON. Fix it and run again.");
  }
  const result = packageSchema.safeParse(json);
  if (result.success) return result.data;
  const keys = result.error.issues.map(({ path }) => path.join(".") || "(whole file)").join(", ");
  throw new Error(`package.json has a wrong value at: ${keys}. Fix it and run again.`);
}

export function findManager(
  field: string | undefined,
  { rootFiles, yarnLock }: Pick<RepoFacts, "rootFiles" | "yarnLock">,
) {
  const locked = (Object.keys(MANAGERS) as Manager[]).filter((name) =>
    MANAGERS[name].locks.some((file) => rootFiles.includes(file)),
  );
  const named = /^(npm|pnpm|yarn|bun)@(\d+\.\d+\.\d+(?:-[\w.]+)?)(?:\+[\w.]+)?$/.exec(field ?? "");
  if (field !== undefined && !named) {
    throw new Error(
      `package.json has the packageManager ${JSON.stringify(field)}. Forge knows npm, pnpm, yarn and bun with a full version, such as "pnpm@10.0.0". Change it and run again.`,
    );
  }
  if (!named && locked.length > 1) {
    throw new Error(
      `There are lock files of ${locked.join(" and ")}. Delete those you do not use, or set "packageManager" in package.json, and run again.`,
    );
  }
  const name = (named?.[1] as Manager | undefined) ?? locked[0] ?? "npm";
  const version = named?.[2];
  const why = named ? "packageManager in package.json" : locked[0] ? "lock file" : "the default";

  const todo: string[] = [];
  if (!locked.includes(name)) {
    todo.push(
      `Commit the lock file of ${name} (${MANAGERS[name].locks[0]}). The install command fails without it.`,
    );
  }
  if (!version && name !== "npm") {
    todo.push(
      `Set "packageManager" in package.json, such as "${name}@" and your full version. Without it, Forge may use another version of ${name} than you do.${name === "bun" ? ' Then put the same version after "bun" in the install command of forge.yml.' : ""}`,
    );
  }
  const yarn1 = version ? version.startsWith("1.") : yarnLock?.includes("# yarn lockfile v1");
  // The job has npm, and pnpm through corepack; the rest is installed here.
  const install = {
    npm: "npm ci",
    pnpm: "pnpm install --frozen-lockfile",
    yarn: `corepack enable yarn && yarn install ${yarn1 ? "--frozen-lockfile" : "--immutable"}`,
    bun: `npm install --global bun${version ? `@${version}` : ""} && bun install --frozen-lockfile`,
  }[name];
  return { name, install, todo, found: `Package manager: ${name} (${why})` };
}

type Tests = {
  command: string;
  /** Added to the install command. */
  install: string;
  junit?: string[];
  found: string;
  todo: string[];
};

/** For a script that runs the tests of every package. `undefined` when Forge cannot be sure. */
function findPackageTests(
  script: string | undefined,
  manager: Manager,
  packages: PackageFacts[],
): Tests | undefined {
  const command = withoutValues(script?.trim() ?? "");
  const all =
    /^(turbo (run )?test|pnpm (-r|--recursive|recursive)( run)? test)(?!\S)/.test(command) &&
    // With these it runs only some packages, or something else too.
    !/ (--filter|-F|--affected|--)(?![\w-])|[|;&<>`$()#]/.test(command);
  if (!all || script?.includes("NODE_OPTIONS=")) return undefined;
  const tests = testsOf(packages);
  const own = tests.filter((one) => one.kind === "node");
  if (own.length === 0) return undefined;

  const { test, args } = MANAGERS[manager];
  const flags = command.startsWith("turbo") ? turboFlags(command) : "";
  const todo = tests.flatMap((one) => {
    if (one.kind === "node") return [];
    const { folder, tool } = one;
    const hint = {
      vitest:
        ' For Vitest, add "--reporter=default --reporter=junit --outputFile.junit=junit.xml".',
      jest: ' For Jest, install jest-junit and add "--reporters=default --reporters=jest-junit".',
      playwright: "",
    };
    return `Forge cannot read the tests of ${folder}, so they prove nothing, but a failure still counts. To use them, make its script "test" write ${folder}/junit.xml, and add that path to app.junit in forge.yml.${tool ? hint[tool] : ""}`;
  });
  const several = own.filter((one) => one.several).map(({ folder }) => folder);
  if (several.length > 0) {
    todo.push(
      `The script "test" of ${several.join(" and ")} starts the test runner more than once. Only the results of the last one can be proof. Join the commands to use all.`,
    );
  }
  todo.push("When a new package gets tests, add its file to app.junit in forge.yml.");
  return {
    command: `${nodeOptions("junit.xml")}${test}${flags && `${args} ${flags}`}`,
    install: "",
    junit: own.map(({ folder }) => `${folder}/junit.xml`),
    found: `Tests: Node test runner in ${own.length === 1 ? "1 package" : `${own.length} packages`} (${own.map(({ folder }) => folder).join(", ")})`,
    todo,
  };
}

/** Turbo starts no test that it has in its cache, stops the others when one fails, and before
 * version 2.3 keeps NODE_OPTIONS for itself. It refuses a flag that is there twice. */
const turboFlags = (script: string) =>
  ["--force", "--continue", "--env-mode=loose"]
    .filter((flag) => !new RegExp(` ${flag.split("=")[0]}(?![\\w-])`).test(script))
    .join(" ");

function findTests(project: z.infer<typeof packageSchema>, manager: Manager): Tests {
  const packages = { ...project.dependencies, ...project.devDependencies };
  const installed = TOOL_NAMES.filter((name) => Object.hasOwn(packages, TOOLS[name].package));
  const { test, args } = MANAGERS[manager];
  // What `npm init` writes is not a test.
  const script = project.scripts.test?.includes("no test specified")
    ? undefined
    : project.scripts.test?.trim();
  const only = installed.length === 1 ? installed[0] : undefined;
  const tool = script ? toolOf(script) : only;

  const todo: string[] = [];
  let command: string = test;
  let found: string;
  if (tool) {
    const { env, flags, command: direct } = TOOLS[tool];
    command = `${env}${script ? test + args : `${EXEC[manager]} ${direct}`} ${flags}`.trimEnd();
    found = `Tests: ${tool} (${script ? "script" : "no script"} "test")`;
    const others = installed.filter((name) => name !== tool);
    if (others.length > 0) {
      todo.push(
        `Only the results of ${tool} count as proof. ${others.join(" and ")} is installed too, but the script "test" does not run it. To count both, make each write its own JUnit file and list them in app.junit.`,
      );
    }
  } else if (script) {
    found = `Tests: the script "test", but Forge cannot tell how it writes a JUnit file`;
    const hints = installed.map((name) => `\n   ${name}: ${TOOLS[name].env}${TOOLS[name].flags}`);
    todo.push(
      `Make "${test}" write a JUnit file to ${JUNIT}, or change app.test in forge.yml. Without that file Forge can prove nothing.${hints.join("")}`,
    );
    if (!/\b(vitest|playwright|jest)\b/.test(script)) {
      todo.push(severalPackages(script, test, args));
    }
  } else {
    found = 'Tests: none found (no script "test")';
    todo.push(
      `Add tests and a script "test" that writes a JUnit file to ${JUNIT}, then run "forge init" again. Without tests Forge can prove nothing.`,
    );
  }
  if (tool === "Jest" && !Object.hasOwn(packages, "jest-junit")) {
    todo.push(`Install the JUnit reporter of Jest: ${ADD[manager]} jest-junit`);
  }
  const browsers = tool === "Playwright" || (!tool && installed.includes("Playwright"));
  const install = browsers ? ` && ${EXEC[manager]} playwright install --with-deps` : "";
  return { command, install, found, todo };
}

/** What to put in forge.yml when the packages of the repo run their own tests. */
function severalPackages(script: string, test: string, args: string): string {
  const flags = turboFlags(script);
  const turbo = /^turbo (?!.*([|;&<>`$()#]| -- ))/.test(script);
  const app = {
    test: `${nodeOptions("junit.xml")}${test}${turbo && flags ? `${args} ${flags}` : ""}`,
    junit: ["apps/web/junit.xml", "packages/core/junit.xml"],
  };
  const advice = `Listing the path of each package that has tests is the safest, because Forge always notices when a listed file is missing. Add each new package to the list. A pattern such as "packages/*/junit.xml" also works, but then a missing file is not noticed when the command succeeds, and nothing is proven when it fails and a folder has no file. Both work with only one test command in each package: a second one writes over the file of the first and can hide a failure. Join them, or let the script of the second set NODE_OPTIONS with another file, and add that file to junit.`;
  return `If the script "test" starts "node --test" or "tsx --test" in several packages${turbo || !flags ? "" : ` (with Turbo, also add ${flags} to its command)`}, put this under "app" in forge.yml, with the paths of your packages that have tests:\n   ${stringify(app, { lineWidth: 0 }).trimEnd().replaceAll("\n", "\n   ")}\n   ${advice}`;
}

/** The tool that gets the flags when they are added to the end of a script, if that is certain. */
function toolOf(script: string): Tool | undefined {
  const parts = script.split("&&").map((part) =>
    part
      .trim()
      .replace(/^((cross-env|[A-Za-z_]\w*=[^\s"'$`]*)\s+)*/, "")
      .replace(/^(npx|pnpm exec|yarn|bunx)\s+/, ""),
  );
  const last = parts.pop() ?? "";
  if (/[|;&<>`$()#]| -- |--(watch|watchAll|ui)(?!\S)/.test(last)) return undefined;
  // The results of an earlier tool would be missing.
  if (parts.some((part) => /\b(vitest|playwright|jest)\b| --test(?!\S)/.test(part)))
    return undefined;
  // After "cd", the file would go to another folder.
  const moved =
    script.includes("NODE_OPTIONS=") || parts.some((part) => /^(cd|pushd)\s/.test(part));
  if (moved && /^(node|tsx) /.test(last)) return undefined;
  return TOOL_NAMES.find((name) => TOOLS[name].script.test(last));
}

/** If other repos can call this workflow, as they do with the one of Forge itself. */
function isShared(source: string): boolean {
  try {
    const on: unknown = parse(source)?.on;
    if (typeof on === "string") return on === "workflow_call";
    if (Array.isArray(on)) return on.includes("workflow_call");
    return typeof on === "object" && on !== null && "workflow_call" in on;
  } catch {
    // Then GitHub cannot run it either.
    return false;
  }
}

function workflow(commit: string): string {
  return `name: Forge
on:
  issues:
    types: [labeled]
permissions: {}
jobs:
  forge:
    permissions:
      contents: write
      issues: write
      pull-requests: write
    uses: ${FORGE_REPO}/.github/workflows/forge.yml@${commit}
    secrets:
      ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
      COPILOT_GITHUB_TOKEN: \${{ secrets.COPILOT_GITHUB_TOKEN }}
      OPENCODE_API_KEY: \${{ secrets.OPENCODE_API_KEY }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
      FORGE_PROJECT_TOKEN: \${{ secrets.FORGE_PROJECT_TOKEN }}
`;
}

/** It gives no secret on, because the jobs need none. */
function verifyWorkflow(commit: string): string {
  return `# Runs the tests of a pull request of Forge again. It starts no agent and has no key.
name: Forge verify
run-name: "Forge verify #\${{ inputs.pull }} \${{ inputs.commit }}"
on:
  workflow_dispatch:
    inputs:
      pull:
        description: The number of the pull request
        required: true
        type: string
      commit:
        description: The full id of its newest commit
        required: true
        type: string
permissions: {}
jobs:
  verify:
    permissions:
      contents: read
      issues: write
      pull-requests: write
    uses: ${FORGE_REPO}/.github/workflows/verify.yml@${commit}
`;
}

/** The version of Forge in the workflow for the restrictions. */
const OWN_CHECK = new RegExp(`(${FORGE_REPO}/\\.github/workflows/check\\.yml@)[0-9a-f]{64}`);

/** For a project with restrictions, so that they hold for the pull requests of people too. */
export const restrictionsWorkflow = (commit: string) => ({
  path: RESTRICTIONS_WORKFLOW,
  content: `# Fails when a pull request breaks a restriction of forge.yml.
name: Restrictions
on:
  pull_request:
permissions: {}
jobs:
  restrictions:
    permissions:
      contents: read
    uses: ${FORGE_REPO}/.github/workflows/check.yml@${commit}
`,
});

const STEPS = [
  "Commit these files and merge them to the default branch. GitHub starts Forge only from there.",
  'On GitHub, in Settings > Actions > General, turn on "Allow GitHub Actions to create and approve pull requests". If that page limits which actions can run, allow ' +
    `${FORGE_REPO} and actions/*.`,
  'In Settings > Secrets and variables > Actions, add the secret ANTHROPIC_API_KEY, or COPILOT_GITHUB_TOKEN when forge.yml has "runtime: copilot", or OPENCODE_API_KEY when it has "runtime: opencode", or OPENAI_API_KEY when it has "runtime: codex". Use a separate key with a low spending limit, or a token that can only use Copilot. Forge never asks for it here.',
  `Create the labels ${READY_LABEL} (starts a run) and ${BLOCKED_LABEL} (Forge sets it when a run stops).`,
  "Use Forge only where you trust everyone who can edit issues, and read an issue before you label it. Its text goes to the agent, and a manipulated agent could leak the model key.",
  "GitHub Free has no draft pull requests for private repos. Forge opens normal ones there, so nothing holds back a merge before your review.",
  "Check that your tests run on Node 24, which Forge uses.",
];

/** Both texts as one list of lines that start with "-" (old), "+" (new) or a space (the same). */
export function lineDiff(before: string, after: string): string {
  const old = before.split("\n");
  const next = after.split("\n");
  // same[i][j]: how many lines the rest of both texts have in common.
  const same = Array.from({ length: old.length + 1 }, () => new Array(next.length + 1).fill(0));
  const at = (i: number, j: number): number => same[i]?.[j] ?? 0;
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      const row = same[i];
      if (row)
        row[j] = old[i] === next[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const lines: string[] = [];
  for (let i = 0, j = 0; i < old.length || j < next.length; ) {
    if (i < old.length && j < next.length && old[i] === next[j]) {
      lines.push(` ${old[i++]}`);
      j++;
    } else if (j >= next.length || (i < old.length && at(i + 1, j) >= at(i, j + 1))) {
      lines.push(`-${old[i++]}`);
    } else {
      lines.push(`+${next[j++]}`);
    }
  }
  // An old file must not send commands to the terminal.
  return lines.join("\n").replace(/[^\P{Cc}\n\t]/gu, "\uFFFD");
}
