import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { watchForCrash } from "../core/crash.js";
import { environmentSchema, fingerprintOf } from "../core/environment.js";
import type { Execution } from "../core/execution.js";
import { ExplainedError } from "../core/failure.js";
import { SCREENSHOTS_FILE } from "../core/screenshots.js";
import {
  RESULTS_FILE,
  TEST_PROBLEMS,
  type TestResults,
  testResultsSchema,
} from "../core/test-report.js";
import type { Run } from "../daemon/run.js";
import { createGit } from "../github/git.js";
import { type Execute, KEPT_BYTES, verifyJob } from "../report/verify-job.js";
import { candidateSchema, loadCandidate } from "./candidate.js";
import { environmentOf } from "./environment.js";
import { PACKAGE_ENDPOINTS, type ProxyOptions, startProxy } from "./proxy.js";
import { PROXY_URL, runInWorker } from "./run-worker.js";
import { HOME, requireWorker, type WorkerLimits } from "./worker.js";
import { checkOut, removeTree, type Workspace } from "./workspace.js";

/** More than the agent gets, because it installs and builds. `diskMb` is only for `/tmp`. */
const LIMITS: WorkerLimits = { memoryMb: 6_144, cpus: 4, processes: 2_048, diskMb: 2_048 };
/** What an install may take from the disk, and what always stays free. */
const MOST_DISK = 10_000_000_000;
const LEAST_FREE = 1_000_000_000;
const MAX_LOG = 5_000_000;

const EVIDENCE = "evidence.json";
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const evidenceSchema = z.strictObject({
  version: z.literal(1),
  identity: candidateSchema.shape.identity,
  /** Of the patch that was tested. */
  patch: sha256,
  environment: environmentSchema,
  fingerprint: sha256,
  /** Of the files with the results, so another file cannot take their place. */
  results: sha256,
  screenshots: sha256,
  at: z.iso.datetime(),
});
/** Says what the results of a local run are about. Forge writes it last. */
export type Evidence = z.infer<typeof evidenceSchema>;

/** Where the results of the tests are. */
export const evidenceFolder = ({ results }: Workspace, { round }: Pick<Execution, "round">) =>
  join(results, `verify-${round}`);
export const evidenceFile = (workspace: Workspace, execution: Execution) =>
  join(evidenceFolder(workspace, execution), EVIDENCE);
export const digestOfFile = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

export type VerifyInput = {
  run: Run;
  environment: NodeJS.ProcessEnv;
  data: string;
  workspace: Workspace;
  execution: Execution;
  log: (line: string) => void;
  signal?: AbortSignal | undefined;
  /** Makes `signal` right for this moment. */
  look?: () => void;
  now?: () => number;
  /** Only for tests. */
  packages?: ProxyOptions;
  limits?: { installMs: number; testMs: number };
};
export type FailedStage = { stage: "install" | "tests" | "report" | "checks"; reason: string };

/** The first stage that did not go well. Without one, everything passed. */
export function failedStage(results: TestResults): FailedStage | undefined {
  if ("problem" in results) {
    const { problem } = results;
    const stage =
      problem === "install_failed"
        ? "install"
        : problem === "crashed" || problem === "tests_incomplete"
          ? "tests"
          : "report";
    return { stage, reason: TEST_PROBLEMS[problem] };
  }
  const { failed, passed } = results.report;
  if (failed > 0) return { stage: "tests", reason: `${failed} tests failed.` };
  if (passed === 0) return { stage: "tests", reason: "No test passed." };
  const open = results.checks?.find(({ status }) => status !== "passed");
  return open && { stage: "checks", reason: `${JSON.stringify(open.command)} ${open.status}.` };
}

/**
 * Runs the tests of the project on a checked patch: the `verify` job of CI, with each command in a
 * new worker. Nothing that the agent left comes in, except the patch. The packages come only from
 * the public registries, and the tests have no network.
 */
export async function verifyCandidate(input: VerifyInput): Promise<TestResults> {
  const { run, environment, data, workspace, execution, log, now = Date.now } = input;
  await requireWorker(run, data);
  const { candidate, patchFile } = loadCandidate(workspace, execution);
  const { baseSha } = execution;
  const git = join(workspace.checkout, ".git");
  const tools = environmentOf({ data, git, baseSha });

  const out = evidenceFolder(workspace, execution);
  removeTree(out);
  mkdirSync(out);
  const root = join(workspace.root, `verify-${execution.round}`);
  removeTree(root);
  const [checkout, home, base] = ["checkout", "home", "base"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  const bin = join(home, ".local/bin");
  for (const folder of [checkout, base, bin]) mkdirSync(folder, { recursive: true });
  try {
    const inCheckout = checkOut({ source: workspace.checkout, baseSha, checkout });
    inCheckout("apply", "--index", "--whitespace=nowarn", patchFile);
    inCheckout("commit", "--quiet", "--no-verify", "--no-gpg-sign", "--message", "candidate");
    const commit = inCheckout("rev-parse", "HEAD");
    refuseOtherTools(checkout, git, baseSha);
    writeFileSync(join(base, "forge.yml"), createGit(git, "", "").text(baseSha, "forge.yml") ?? "");
    // As `corepack enable pnpm` in CI. The first one lets `corepack enable yarn` work here too.
    const corepack = "/usr/local/lib/node_modules/corepack/dist";
    for (const name of ["corepack", "pnpm", "pnpx"]) {
      symlinkSync(`${corepack}/${name}.js`, join(bin, name));
    }

    const code = await verifyJob({
      // Nothing of this computer, so there is no login that a message could show.
      environment: {
        PATH: environment.PATH,
        ...{ FORGE_BASE: base, FORGE_CHECKOUT: checkout, FORGE_COMMIT: commit },
      },
      folder: out,
      log,
      toRunner: () => {},
      execute: inWorkers(input, { work: checkout, home }, join(out, "output.log")),
      ...(input.limits && { limits: input.limits }),
    });
    input.look?.();
    input.signal?.throwIfAborted();
    if (code !== 0) throw new ExplainedError("Forge could not start the tests. Run it again.");
    const results = join(out, RESULTS_FILE);
    const evidence: Evidence = {
      ...{ version: 1, identity: candidate.identity, patch: candidate.patch.sha256 },
      ...{ environment: tools, fingerprint: fingerprintOf(tools) },
      results: digestOfFile(results),
      screenshots: digestOfFile(join(out, SCREENSHOTS_FILE)),
      at: new Date(now()).toISOString(),
    };
    writeFileSync(join(out, EVIDENCE), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    return testResultsSchema.parse(JSON.parse(readFileSync(results, "utf8")));
  } finally {
    // It can be a gigabyte, and nobody may use it again.
    removeTree(root);
  }
}

/** Another package manager would not be the one that the evidence names. */
function refuseOtherTools(checkout: string, git: string, baseSha: string) {
  const managerIn = (source: string | undefined) =>
    z.object({ packageManager: z.string().optional() }).safeParse(JSON.parse(source ?? "{}")).data
      ?.packageManager;
  let same = false;
  try {
    const before = managerIn(createGit(git, "", "").text(baseSha, "package.json"));
    same = managerIn(readFileSync(join(checkout, "package.json"), "utf8")) === before;
  } catch {
    // The patch removes the file, or breaks it.
  }
  if (!same) {
    throw new ExplainedError(
      'toolchain: The patch changes "packageManager" in package.json, or breaks that file. A person has to change the tools of a project first. Then start the story again.',
    );
  }
}

function inWorkers(
  { run, environment, data, execution, log, signal, look, packages }: VerifyInput,
  writable: { work: string; home: string },
  logFile: string,
): Execute {
  let count = 0;
  let logged = 0;
  const free = () => {
    const { bavail, bsize } = statfsSync(writable.work);
    return bavail * bsize;
  };
  const atStart = free();
  const stopIfLate = () => {
    look?.();
    signal?.throwIfAborted();
  };
  return async (command, stage, timeoutMs) => {
    stopIfLate();
    const watch = watchForCrash();
    let output = "";
    const full = new AbortController();
    // A quota for a folder needs an administrator, so Forge looks at the disk itself.
    const guard = setInterval(() => {
      const now = free();
      if (now < LEAST_FREE || atStart - now > MOST_DISK) full.abort();
    }, 1_000);
    const proxy =
      stage === "install"
        ? await startProxy(packages ?? { endpoints: PACKAGE_ENDPOINTS })
        : undefined;
    try {
      const { exitCode, timedOut } = await runInWorker({
        ...{ run, environment, data, writable, proxy, limits: LIMITS },
        id: `${execution.run}-${execution.attempt}-${execution.round}-v${++count}`,
        signal: AbortSignal.any([full.signal, ...(signal ? [signal] : [])]),
        job: {
          ...{ command: "bash", args: ["-e", "-o", "pipefail", "-c", command], input: "" },
          ...{ timeoutMs: Math.max(timeoutMs, 1), graceMs: 0 },
          env: {
            CI: "true",
            PATH: `${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
            // Where `npm install --global` can write.
            npm_config_prefix: `${HOME}/.local`,
            ...{ COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
            COREPACK_NPM_REGISTRY: "https://registry.npmjs.org",
            // Node and Yarn do not look for a proxy by themselves, and Corepack is a program of Node.
            ...(proxy && { NODE_USE_ENV_PROXY: "1", YARN_HTTPS_PROXY: PROXY_URL }),
          },
        },
        onOutput: (chunk) => {
          watch.read(chunk);
          output = (output + chunk).slice(-KEPT_BYTES);
          if (logged < MAX_LOG) appendFileSync(logFile, chunk);
          logged += chunk.length;
        },
      });
      const ok = exitCode === 0 && !timedOut;
      const reason = timedOut
        ? "took too long and was stopped"
        : `ended with exit code ${exitCode ?? "none"}`;
      return { ok, reason, crashed: watch.crashed(), timedOut, output };
    } catch (error) {
      stopIfLate();
      if (!full.signal.aborted && !(error instanceof ExplainedError)) throw error;
      const reason = full.signal.aborted
        ? "used too much of the disk"
        : `ended early, for example because it used too much memory: ${(error as Error).message}`;
      return { ok: false, reason, crashed: false, timedOut: false, output };
    } finally {
      clearInterval(guard);
      proxy?.close();
      if (proxy?.denied.length) {
        const hosts = [...new Set(proxy.denied)].join(", ");
        log(`The install asked for places that Forge does not allow: ${hosts}.`);
      }
    }
  };
}
