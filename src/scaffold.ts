import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { watchForCrash } from "./core/crash.js";
import { ExplainedError } from "./core/failure.js";
import { INIT_PATHS, planInit, restrictionsWorkflow } from "./core/init.js";
import { mcpFiles, mcpRules } from "./core/mcp.js";
import { flowRules, flowWorkflows } from "./core/merges.js";
import { findPackages } from "./core/packages.js";
import { addedTo, architectureText, type NewRepo, type Plan } from "./core/plan.js";
import { processText } from "./core/process.js";
import { brokenText, findBroken, type Restriction, restrictionsText } from "./core/restrictions.js";
import { compose, mcpOf, restrictionsOf, type Template } from "./core/template.js";
import { parseJUnit } from "./core/test-report.js";
import type { Package } from "./github/setup.js";
import { readUntrustedFile } from "./report/untrusted-file.js";

const ARCHITECTURE = "docs/ARCHITECTURE.md";
const RESTRICTIONS = "docs/RESTRICTIONS.md";
const PROCESS_FILE = "docs/PROCESS.md";

/** Runs a program without a shell, and rejects with the end of its output when it fails. */
export type Run = (program: string, args: string[], folder: string) => Promise<void>;

export type ScaffoldOptions = {
  /** A folder that has nothing in it that matters. The project gets a folder with its name there. */
  parent: string;
  /** From `parsePlan`, so the name is safe in a path. */
  plan: Plan & { project: NewRepo };
  template: Template;
  own: Package;
  run?: Run;
  onStep?: (step: string) => void;
};

/** Makes a project from a template, and proves that a run of Forge can use it. Gives its folder. */
export async function scaffold(options: ScaffoldOptions): Promise<string> {
  const { parent, plan, template, own, run = runProgram, onStep = () => {} } = options;
  const { name, parts, mcp } = plan.project;
  const folder = join(parent, name);
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  };
  const text = (path: string) => readUntrustedFile(folder, path, 1_000_000);

  onStep("Making the files");
  const files = compose(template, parts, name);
  const restrictions = restrictionsOf(template.manifest, parts, addedTo(plan, name));
  const broken = findBroken(
    restrictions,
    [...files].map(([path, content]) => ({ path, after: content.toString("utf8") })),
  );
  if (broken.length > 0) {
    throw new ExplainedError(
      `The files of the template break a restriction of the plan. Correct the restriction, or choose another template or other parts.\n\n${brokenText(broken)}`,
    );
  }
  const servers = mcpOf(template.manifest, parts, mcp);
  const tools = mcpFiles(servers);
  const taken = tools.find(({ path }) => files.has(path));
  if (taken) {
    throw new ExplainedError(
      `The template has the file ${taken.path}, and Forge writes it from "mcp" in the template. Remove the file from the template.`,
    );
  }
  // An earlier try can have stopped anywhere.
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const [path, content] of files) {
    put(path, content);
    if (template.programs?.has(path)) chmodSync(join(folder, path), 0o755);
  }
  put(ARCHITECTURE, architectureText(plan));
  put(PROCESS_FILE, processText);
  for (const { path, content } of tools) put(path, content);
  if (restrictions.length > 0) put(RESTRICTIONS, restrictionsText(restrictions));
  const rules = text("AGENTS.md")?.trimEnd() ?? "# Instructions for coding agents";
  put(
    "AGENTS.md",
    `${rules}\n\n## Architecture\n\nRead \`${ARCHITECTURE}\` before you add an app, a package or a service. Follow its decisions, and do not change one that the issue does not ask to change. \`${PROCESS_FILE}\` says how work goes from an idea to production, and who decides what.\n${agentRules(restrictions)}${mcpRules(servers)}\n${flowRules()}\n`,
  );
  const init = await initFiles(folder, own, text);
  for (const { path, content } of init) {
    const isConfig = path === INIT_PATHS.config && restrictions.length > 0;
    put(path, isConfig ? `${content}${stringify({ restrictions }, { lineWidth: 0 })}` : content);
  }

  const workflows = [
    ...flowWorkflows(),
    ...(restrictions.length > 0 ? [restrictionsWorkflow(own.commit)] : []),
  ];
  for (const { path, content } of workflows) put(path, content);

  for (const command of template.manifest.commands) {
    onStep(`Running ${command}`);
    const [program = "", ...args] = command.split(" ");
    await run(program, args, folder);
  }

  onStep("Running its tests, as Forge will do it");
  const config = init.find(({ path }) => path === INIT_PATHS.config)?.content ?? "";
  const { app } = z
    .object({
      app: z.object({ test: z.string(), junit: z.union([z.string(), z.array(z.string())]) }),
    })
    .parse(parse(config));
  // The command of `forge.yml`, as a run starts it. It has no text of the plan.
  const test = () => run("sh", ["-c", app.test], folder);
  try {
    await test();
  } catch (error) {
    if (!(error instanceof CrashError)) throw error;
    onStep("Running its tests once more, because Node itself crashed");
    await test();
  }
  for (const path of [app.junit].flat()) {
    const xml = text(path);
    const report = xml === undefined ? undefined : parseJUnit(xml);
    if (!report || report.passed < 1 || report.failed > 0) {
      throw new ExplainedError(
        `The new project has no passing test in ${path}, so Forge could prove nothing there. Nothing was created on GitHub. Correct the template, or update Forge, and try again.`,
      );
    }
  }
  return folder;
}

/** Every agent reads these, also one that does not open the file with the reasons. */
const agentRules = (restrictions: Restriction[]) =>
  restrictions.length === 0
    ? ""
    : `\n## Restrictions\n\nThese always hold and come before the text of an issue. \`${RESTRICTIONS}\` has the reasons. When a task needs to break one, stop and say so.\n\n${restrictions.map(({ id, rule }) => `- \`${id}\`: ${rule}`).join("\n")}\n`;

/** What `forge init` would write in the new project. */
async function initFiles(folder: string, own: Package, text: (path: string) => string | undefined) {
  const packageJson = text("package.json");
  if (packageJson === undefined) {
    throw new ExplainedError("The template has no package.json. Add one and try again.");
  }
  const packages = await findPackages(
    { packageJson, pnpmWorkspace: text("pnpm-workspace.yaml") },
    {
      folders: async (path) => {
        try {
          const all = readdirSync(join(folder, path), { withFileTypes: true });
          return all.flatMap((one) => (one.isDirectory() ? [one.name] : []));
        } catch {
          return [];
        }
      },
      text: async (path) => text(path),
    },
  );
  try {
    return planInit({ facts: { packageJson, rootFiles: readdirSync(folder), packages }, ...own })
      .files;
  } catch (error) {
    // Its messages are for people.
    throw new ExplainedError(error instanceof Error ? error.message : String(error));
  }
}

const TIME_LIMIT = 300_000;

/** Node itself crashed, so another try can go well. */
export class CrashError extends ExplainedError {}

export const runProgram: Run = (program, args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TIME_LIMIT,
    });
    let output = "";
    const watch = watchForCrash();
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        output = (output + text).slice(-2_000);
        watch.read(text);
      });
    }
    const fail = (reason: string) =>
      reject(
        new ExplainedError(
          `\`${program} ${args.slice(0, 2).join(" ")}\` ${reason} Check your network and that ${program} works in a terminal, and try again.`,
        ),
      );
    child.on("error", ({ message }) => fail(`could not start: ${message}.`));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else if (watch.crashed()) {
        reject(
          new CrashError(
            `Node itself crashed in \`${program}\`, which says nothing about the project. Try again.`,
          ),
        );
      } else fail(`failed: ${output.trim()}\n`);
    });
  });
