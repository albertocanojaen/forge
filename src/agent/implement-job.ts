import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import {
  AGENT_SECRETS,
  type AgentExit,
  type AgentRun,
  agentRunSchema,
  buildPrompt,
  readAgentExit,
} from "../core/agent-run.js";
import { type Brief, buildBrief, isSource } from "../core/brief.js";
import { type Config, laterAgentOf, parseConfig, type Runtime } from "../core/config.js";
import { CREDITS_PER_USD } from "../core/cost.js";
import { DESIGN_FILES, parseKit } from "../core/design-kit.js";
import { type FixedValue, fixedValuesIn } from "../core/fixed-values.js";
import { kindOf } from "../core/kind.js";
import { isPackageFile } from "../core/new-packages.js";
import { readQuestions } from "../core/questions.js";
import {
  BEFORE,
  FEWEST_CREDITS,
  ROUND_FILE,
  type Round,
  roundSchema,
  shareOf,
} from "../core/rounds.js";
import { withSetupOf } from "../core/start-setup.js";
import { designFor } from "../core/story-design.js";
import { rulesFor, type StoryRules } from "../core/story-rules.js";
import { type WorkItem, workItemSchema } from "../core/work-item.js";
import { runClaude } from "./claude.js";
import { runCodex } from "./codex.js";
import { runCopilot } from "./copilot.js";
import { runOpenCode } from "./opencode.js";
import type { AgentOptions } from "./program.js";
import { type Snapshot, takeSnapshot } from "./snapshot.js";

const envSchema = z.object({
  /** The clean checkout of the base commit that the agent works in. */
  FORGE_CHECKOUT: z.string().min(1),
  PATH: z.string().min(1),
  /** Only in a later round, which then has the files of the round before it in `before`. */
  ROUND: z
    .string()
    .regex(/^(-[23])?$/)
    .default(""),
});

export type ImplementOptions = {
  environment: NodeJS.ProcessEnv;
  /** Where `work-item.json` is, and where the results go. Must be outside the checkout. */
  folder: string;
  log: (line: string) => void;
  runAgent?: typeof startAgent;
  now?: () => number;
  /** False where nothing updates the lockfile after the agent. */
  packages?: boolean;
};

/** Only there when the agent changed which packages the repo uses. It starts the job `packages`. */
export const PACKAGES_FILE = "packages.json";

/** Runs the agent that `forge.yml` of the base commit chooses, with the setup from `gate`. */
export function startAgent(options: AgentOptions): Promise<AgentExit> {
  const { limits } = options;
  switch (limits.runtime) {
    case "claude-code":
      return runClaude({ ...options, limits });
    case "copilot":
      return runCopilot({ ...options, limits });
    case "opencode":
      return runOpenCode({ ...options, limits });
    case "codex":
      return runCodex({ ...options, limits });
  }
}

/**
 * The `implement` job: writes `run.json`, and `changes.patch` only when the status is "ok".
 * Any exit code other than 0 stops the jobs that need this one.
 */
export async function implementJob(options: ImplementOptions): Promise<number> {
  const { environment, folder, log, runAgent = startAgent, now = Date.now, packages } = options;
  const patchFile = join(folder, "changes.patch");
  const runFile = join(folder, "run.json");
  const packagesFile = join(folder, PACKAGES_FILE);
  for (const file of [patchFile, runFile, packagesFile]) rmSync(file, { force: true });

  const env = envSchema.safeParse(environment);
  if (!env.success) {
    const names = env.error.issues.map((issue) => issue.path.join(".")).join(", ");
    log(`Error: missing or wrong environment variables: ${names}. Run this in GitHub Actions.`);
    return 1;
  }
  // A child can read the environment of its parent, so leaving the token out of its own is not enough.
  const token = writeTokenIn(environment);
  if (token) {
    log(`Error: ${token} is set, and the agent must not get it. Remove it from this job.`);
    return 1;
  }
  const { PATH: path } = env.data;
  const secrets = Object.values(AGENT_SECRETS).flatMap((name) => environment[name] || []);

  let checkout: string;
  let workItem: WorkItem;
  try {
    checkout = realpathSync(env.data.FORGE_CHECKOUT);
    workItem = workItemSchema.parse(
      JSON.parse(readFileSync(join(folder, "work-item.json"), "utf8")),
    );
  } catch {
    log("Error: FORGE_CHECKOUT or work-item.json is missing or not valid. Run `forge gate` first.");
    return 1;
  }
  const fromCheckout = relative(checkout, realpathSync(folder));
  if (!fromCheckout.startsWith("..") && !isAbsolute(fromCheckout)) {
    log("Error: the results would land in the checkout. Run this from a folder outside it.");
    return 1;
  }

  const start = now();
  const temp = mkdtempSync(join(tmpdir(), "forge-implement-"));
  let run: Omit<AgentRun, "durationMs">;
  let patch: Buffer | undefined;
  let started = false;
  let formats = false;
  let fixed: FixedValue[] = [];
  let briefed: Pick<AgentRun, "brief" | "left_out"> = {};
  try {
    const snapshot = takeSnapshot(checkout, join(temp, "base.git"), workItem.baseSha);
    if (snapshot.diff().length > 0) {
      throw new Error("The checkout is not a clean copy of the base commit. Check it out again.");
    }
    const file = parseConfig(snapshot.readFile("forge.yml"));
    const round = env.data.ROUND ? readRound(folder) : undefined;
    // A trial is only about the first round, so what it left open gets the usual setup.
    const isUsual = round && workItem.setup?.by === "trial";
    const config = isUsual ? file : withSetupOf(file, workItem.setup);
    const limits = limitsOf(round ? { ...config, agent: laterAgentOf(config) } : config, round);
    // From `gate` in the first round, when a person sent a message about the earlier work.
    const patchBefore = join(folder, BEFORE, "changes.patch");
    const goesOn = round !== undefined || existsSync(patchBefore);
    if (goesOn) snapshot.apply(patchBefore);
    const before = round ? snapshot.diff() : Buffer.alloc(0);
    const modelKey = keyFor(config.agent.runtime, environment);
    const instructionsFile = join(temp, "AGENTS.md");
    writeFileSync(instructionsFile, snapshot.readFile("AGENTS.md") ?? "");
    const home = join(temp, "home");
    mkdirSync(home);

    const isFirst = config.brief && !goesOn;
    const { state, leftOut = [], ...help } = isFirst ? briefOf(workItem, snapshot) : {};
    if (state === "failed") log("Forge could not make the brief, so the agent starts without it.");
    briefed = {
      ...(state && { brief: state }),
      ...(leftOut.length > 0 && { left_out: leftOut }),
    };

    started = true;
    formats = packages !== false && config.app.format !== undefined;
    run = readAgentExit(
      await runAgent({
        checkout,
        home,
        instructionsFile,
        prompt: buildPrompt(
          workItem,
          config,
          round?.findings ?? (goesOn ? [] : undefined),
          packages,
          { ...help, design: designOf(workItem, snapshot) },
        ),
        limits,
        modelKey,
        path,
        timeoutMs: config.agent.timeout_minutes * 60_000,
      }),
      limits,
    );
    // Later there is work already, and what is open then is about that.
    const questions =
      run.status === "ok" && config.questions && !goesOn
        ? readQuestions(run.summary, workItem.criteria)
        : undefined;
    if (questions) {
      run = { ...run, status: "asked", summary: questions };
    } else if (run.status === "ok") {
      try {
        patch = snapshot.diff();
        if (patch.length === 0 || patch.equals(before)) run.status = "no_changes";
        if (secrets.some((secret) => patch?.includes(secret))) {
          throw new Error(
            "The changes contain the model key, so they are not used. Replace the key.",
          );
        }
        fixed = fixedIn(patch, snapshot);
      } catch (error) {
        run = { ...run, status: "failed", summary: messageOf(error) };
      }
    }
  } catch (error) {
    run = { status: "failed", summary: messageOf(error), costUsd: started ? null : 0 };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  // The summary can get to the issue. The home folder of the agent is in `temp`.
  let summary = run.summary.replaceAll(temp, "[temp]");
  for (const secret of secrets) summary = summary.replaceAll(secret, "[model key]");
  const result = agentRunSchema.parse({
    ...run,
    ...briefed,
    ...(fixed.length > 0 && { fixed_values: fixed }),
    summary,
    attempt: attemptOf(environment),
    durationMs: Math.max(0, Math.round(now() - start)),
  });
  if (result.status === "ok" && patch) {
    writeFileSync(patchFile, patch);
    const headers = patch.toString("latin1").matchAll(/^diff --git a\/.+ b\/(.+)$/gm);
    // The job `packages` runs only when this file is there.
    if (formats || [...headers].some(([, path = ""]) => isPackageFile(path))) {
      writeFileSync(packagesFile, '{ "changed": true }\n');
    }
  }
  writeFileSync(runFile, `${JSON.stringify(result, null, 2)}\n`);
  // The summary can hold agent output, which GitHub Actions could read as a command in the log.
  log(`The agent run ended as "${result.status}". The summary is in run.json.`);
  return result.status === "ok" ? 0 : 1;
}

type Help = {
  state?: AgentRun["brief"];
  brief?: Brief | undefined;
  rules?: StoryRules["rules"];
  leftOut?: string[];
};
/** Only a help, so a problem never stops the run. */
function briefOf(workItem: WorkItem, { readFile, readFiles }: Snapshot): Help {
  try {
    const brief = buildBrief(workItem, readFiles(isSource));
    const kind = workItem.kind ?? kindOf({ title: workItem.title, labels: [] });
    return { state: brief ? "used" : "empty", brief, ...rulesFor({ kind, brief, readFile }) };
  } catch {
    return { state: "failed" };
  }
}

/** In every round, because each one can change a screen. Only a help too. */
function designOf(workItem: WorkItem, { readFile }: Snapshot) {
  try {
    return designFor(workItem, readFile);
  } catch {
    return undefined;
  }
}

/** For the proof. It compares with the design of the base commit, and never stops a run. */
function fixedIn(patch: Buffer, { readFile }: Snapshot): FixedValue[] {
  try {
    const css = readFile(DESIGN_FILES.tokens);
    return css === undefined ? [] : fixedValuesIn(patch.toString("utf8"), parseKit(css));
  } catch {
    return [];
  }
}

/** Without it, a later round would start from nothing and with the whole budget. */
export const readRound = (folder: string): Round =>
  roundSchema.parse(JSON.parse(readFileSync(join(folder, BEFORE, ROUND_FILE), "utf8")));

/** What is left for a later round. Only an agent whose limit is money gets one. */
export function limitsOf({ agent, review }: Config, round: Round | undefined): Config["agent"] {
  if (!round) return agent;
  const share = shareOf(round.left, review !== false);
  if (agent.runtime === "claude-code") return { ...agent, max_usd: Math.min(agent.max_usd, share) };
  if (agent.runtime !== "copilot") {
    throw new Error(`The agent "${agent.runtime}" has no limit in dollars, so it gets one round.`);
  }
  // Without the small part, 0.3 dollars could be 29 credits.
  const credits = Math.floor(share * CREDITS_PER_USD + 0.1);
  if (credits < FEWEST_CREDITS) {
    throw new Error(`Only ${credits} AI credits are left, and Copilot needs ${FEWEST_CREDITS}.`);
  }
  return { ...agent, max_credits: Math.min(agent.max_credits, credits) };
}

/** Which attempt of the workflow run this is, or `undefined` outside GitHub Actions. */
export const attemptOf = ({ GITHUB_RUN_ATTEMPT: attempt = "" }: NodeJS.ProcessEnv) =>
  /^[1-9]\d{0,5}$/.test(attempt) ? Number(attempt) : undefined;

/** The name of a token that no job with an agent may have. */
export const writeTokenIn = (environment: NodeJS.ProcessEnv) =>
  ["GITHUB_TOKEN", "GH_TOKEN"].find((name) => environment[name]);

/** The key of the chosen agent. The key of another one must not be here, because a child can read it. */
export function keyFor(runtime: Runtime, environment: NodeJS.ProcessEnv): string {
  const name = AGENT_SECRETS[runtime];
  const other = Object.values(AGENT_SECRETS).find((key) => key !== name && environment[key]);
  if (other) {
    throw new Error(
      `${other} is set, but forge.yml chooses the agent "${runtime}". Remove it from this job.`,
    );
  }
  const key = environment[name];
  if (key) return key;
  throw new Error(
    `The agent "${runtime}" needs the secret ${name}. Add it in the settings of the repo, under Secrets and variables > Actions, pass it on in the workflow that calls Forge, and run again.`,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
