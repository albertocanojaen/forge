import { spawn } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ExplainedError } from "./core/failure.js";
import { INIT_PATHS, planInit } from "./core/init.js";
import type { Layout } from "./core/plan.js";
import { parseJUnit } from "./core/test-report.js";
import type { Package } from "./github/setup.js";
import { readUntrustedFile } from "./report/untrusted-file.js";

/** Fixed, so the same Forge always makes the same app. Its lock file has the rest. */
const GENERATOR = "create-vite@9.4.2";
const TEST_TOOLS = [
  "vitest@5.1.2",
  "jsdom@31.3.0",
  "@testing-library/react@16.3.3",
  "@testing-library/dom@10.4.2",
];

const COMMANDS = {
  spa: (name: string) => ({
    make: ["exec", "--yes", "--", GENERATOR, name, "--template", "react-ts", "--no-interactive"],
    install: ["install", "--save-dev", "--save-exact", "--ignore-scripts", ...TEST_TOOLS],
    test: ["test"],
    build: ["run", "build"],
  }),
} satisfies Record<Layout, (name: string) => Record<string, string[]>>;

/** What will run, for a person to read before saying yes. */
export const commandsOf = (layout: Layout, name: string): string[] =>
  Object.values(COMMANDS[layout](name)).map((args) => `npm ${args.join(" ")}`);

const VITEST_CONFIG = `import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({ test: { environment: 'jsdom', globals: true } }),
)
`;
// Without the id of a criterion, or this test would count as proof for a story.
const FIRST_TEST = `import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import App from './App'

it('counts the clicks on the button', () => {
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'Count is 0' }))
  expect(screen.getByRole('button', { name: 'Count is 1' })).toBeDefined()
})
`;

/** Runs a program without a shell, and rejects with the end of its output when it fails. */
export type Run = (program: string, args: string[], folder: string) => Promise<void>;

export type ScaffoldOptions = {
  /** A folder that has nothing in it that matters. The app gets a folder with its name there. */
  parent: string;
  /** Checked by `parsePlan`, so it is safe in a path and as an argument. */
  name: string;
  layout: Layout;
  own: Package;
  run?: Run;
  onStep?: (step: string) => void;
};

/** Makes an app that has one test, and proves that a run of Forge can use it. Gives its folder. */
export async function scaffold(options: ScaffoldOptions): Promise<string> {
  const { parent, name, layout, own, run = runProgram, onStep = () => {} } = options;
  const commands = COMMANDS[layout](name);
  const folder = join(parent, name);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  // An earlier try can have stopped anywhere.
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(parent, { recursive: true });

  onStep("Making the app");
  await run("npm", commands.make, parent);

  onStep("Installing its packages");
  await run("npm", commands.install, folder);
  await run("npm", ["pkg", "set", "scripts.test=vitest run"], folder);
  put("vitest.config.ts", VITEST_CONFIG);
  put("src/App.test.tsx", FIRST_TEST);
  appendFileSync(join(folder, ".gitignore"), "\n# Test results\nreports\nevidence\n");

  const packageJson = readFileSync(join(folder, "package.json"), "utf8");
  let plan: ReturnType<typeof planInit>;
  try {
    plan = planInit({ facts: { packageJson, rootFiles: readdirSync(folder) }, ...own });
  } catch (error) {
    // Its messages are for people.
    throw new ExplainedError(error instanceof Error ? error.message : String(error));
  }
  for (const { path, content } of plan.files) put(path, content);

  onStep("Running its test and its build");
  const config = plan.files.find(({ path }) => path === INIT_PATHS.config)?.content ?? "";
  const { app } = z
    .object({ app: z.object({ test: z.string(), junit: z.string() }) })
    .parse(parse(config));
  // The command of `forge.yml`, as a run starts it. It has no text of the plan.
  await run("sh", ["-c", app.test], folder);
  const xml = readUntrustedFile(folder, app.junit, 1_000_000);
  const report = xml === undefined ? undefined : parseJUnit(xml);
  if (!report || report.passed < 1 || report.failed > 0) {
    throw new ExplainedError(
      "The new app has no passing test, so Forge could prove nothing in it. Nothing was created on GitHub. Update Forge and try again.",
    );
  }
  await run("npm", commands.build, folder);
  return folder;
}

const TIME_LIMIT = 300_000;

export const runProgram: Run = (program, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TIME_LIMIT,
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        output = (output + text).slice(-2_000);
      });
    }
    const fail = (reason: string) =>
      reject(
        new ExplainedError(
          `\`${program} ${args.slice(0, 2).join(" ")}\` ${reason} Check your network and that npm works in a terminal, and try again.`,
        ),
      );
    child.on("error", ({ message }) => fail(`could not start: ${message}.`));
    child.on("close", (code) => (code === 0 ? resolve() : fail(`failed: ${output.trim()}\n`)));
  });
