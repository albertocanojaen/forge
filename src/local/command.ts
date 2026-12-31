import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { addCosts, costOf, costText } from "../core/cost.js";
import { type Execution, MAX_ROUNDS, stateOf } from "../core/execution.js";
import { type Grant, grantFor } from "../core/execution-policy.js";
import { ExplainedError } from "../core/failure.js";
import { summarizeWays, wayText } from "../core/pilot.js";
import { nextRound, shareOf } from "../core/rounds.js";
import { createRun, plain, type Run } from "../daemon/run.js";
import { createService, unitFile, userEnvironment } from "../daemon/service.js";
import { type Api, createApi } from "../github/api.js";
import { readCiRuns } from "../github/pilot.js";
import { ghToken } from "../server/login.js";
import { configFile, createRepoList, dataFolder, repoName } from "../server/repo-list.js";
import { OWN_VERSION } from "../update.js";
import {
  type AdmissionGitHub,
  type Admitted,
  admitLocal,
  createAdmissionGitHub,
  recheck,
} from "./admission.js";
import { loadCandidate } from "./candidate.js";
import { installClaude } from "./claude-program.js";
import { comparisonText, prepareComparison, resultText, runComparison } from "./compare.js";
import { drillProblem, runDrills } from "./drill.js";
import { installImage } from "./image.js";
import { type Entry, type Journal, noRun, openJournal, remainingOf } from "./journal.js";
import { localKey } from "./local-agent.js";
import { localRuns } from "./pilot.js";
import { type PreviewOptions, preview } from "./preview.js";
import { type LocalProof, localProof, proveCandidate } from "./proof.js";
import { type Publisher, publisherOf, publishRun, verifyInCi } from "./publish.js";
import {
  type Check,
  checkComputer,
  checkRepo,
  checkText,
  isFailed,
  requireAll,
  requireEnvironment,
} from "./readiness.js";
import { cancelRun, cleanUp, hasFiles, KEPT_DAYS, reconcile, revoke } from "./recovery.js";
import { asksReview, baseConfig, reviewCandidate } from "./review.js";
import { claimStory, limitOf, sameStory } from "./start.js";
import { missingCapability, missingText } from "./worker.js";
import { removeTree, workspaceOf } from "./workspace.js";

const USAGE = `Usage: forge local <command>

  setup                      Get the worker and its agent, and check what this computer can do
  drill                      Rehearse a whole run and its accidents here. It needs no key and no network
  check [OWNER/REPO]         Say what is missing for local runs. Run it in a clone of the repo
  allow OWNER/REPO [DOLLARS] Let stories of this repo run here, for at most so much each (default 5)
  forbid OWNER/REPO          Take that back
  preview OWNER/REPO NUMBER  Let the agent work on one story here. Run it in a clone of the repo
  queue OWNER/REPO NUMBER    The same, and the tests, in the service. You can close the terminal
  verify RUN                 Run the tests of the project on the patch of a run. It costs nothing
  review RUN                 Let a second agent judge the patch, when forge.yml asks for it. It costs money
  revise RUN [TEXT]          Let the agent work on what is still open, or on what you write. It costs money
  publish RUN                Open a draft pull request with the patch of a run
  list                       Show the runs of this computer
  cancel RUN                 Stop a run and its workers
  retry RUN                  Let the agent work again after a stop in the middle. It costs money
  measure OWNER/REPO…        Compare the runs here with those in CI (--days 30). It only reads
  compare FILE               Run the stories in FILE with and without the brief. It costs money
  clean                      Delete the files of runs that are older than ${KEPT_DAYS} days
  show RUN                   Show the patch of a run and what its tests prove
`;

export type LocalOptions = {
  args: string[];
  environment: NodeJS.ProcessEnv;
  /** Where the command runs. For \`preview\`, a clone of the repo. */
  folder: string;
  log: (line: string) => void;
  /** Leave it out when nobody can answer. Then nothing starts. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
  /** Ends when the person stops the command. */
  signal?: AbortSignal;
  run?: Run;
  fetch?: typeof fetch;
  now?: () => number;
  /** Only for tests. */
  github?: (repo: string) => Promise<AdmissionGitHub>;
  publisher?: (repo: string) => Promise<Publisher>;
  wait?: (ms: number) => Promise<unknown>;
  agent?: PreviewOptions["agent"];
  data?: string;
  api?: Api;
  drills?: Parameters<typeof runDrills>[0]["drills"];
};

const DEFAULT_DOLLARS = 5;
/** Before the first local run of a repo. A person has to read it once. */
export const WARNING = `Before you allow this, know that:

- The text of an issue goes to a model. Somebody who can write issues can try to steer it.
- The model service gets the source code of the repo, and the story.
- The agent works in a worker without your files, your logins and the network. It gets only the
  key of the model, and it can reach only the model service.
- Each run costs money of that key, up to the limit.`;

const fromGitHub = async (repo: string) =>
  createAdmissionGitHub({ api: createApi({ token: ghToken }), repo, token: await ghToken() });

/** `forge local`: everything that runs a story on this computer. */
export async function local(options: LocalOptions): Promise<number> {
  const { log } = options;
  const [command = "", ...rest] = options.args;
  const commands: Record<string, (options: LocalOptions, args: string[]) => Promise<number>> = {
    ...{
      setup,
      drill,
      check,
      allow,
      forbid,
      preview: previewStory,
      queue,
      verify,
      review,
      revise,
      publish,
      list,
      cancel,
      retry,
      measure,
      compare,
      clean,
      show,
    },
  };
  try {
    const action = Object.hasOwn(commands, command) ? commands[command] : undefined;
    if (action) return await action(options, rest);
  } catch (error) {
    if (error instanceof UsageError) {
      log(USAGE);
      return 2;
    }
    if (!(error instanceof ExplainedError)) throw error;
    log(`Error: ${plain(error.message)}`);
    return 1;
  }
  log(USAGE);
  return 2;
}
class UsageError extends Error {}

function parts(options: LocalOptions) {
  const { environment, run = createRun(userEnvironment(environment)) } = options;
  const { data = dataFolder(environment) } = options;
  return { run, data, list: createRepoList(configFile(environment)) };
}

async function setup(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError();
  const { log, fetch: get = fetch } = options;
  const { run, data } = parts(options);
  log("Getting the worker and its Claude Code, about 250 MB the first time…");
  await Promise.all([installImage({ data, fetch: get }), installClaude({ data, fetch: get })]);
  const missing = await missingCapability({ run, data });
  if (missing) throw new ExplainedError(missingText(missing));
  log("This computer can run a worker.");
  return 0;
}

/** A rehearsal with a scripted agent. Its result counts for this version of Forge. */
async function drill(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError();
  const { environment, log } = options;
  const { run, data } = parts(options);
  const missing = await missingCapability({ run, data });
  if (missing) throw new ExplainedError(missingText(missing));
  log("Four drills with a small project and a scripted agent…");
  const results = await runDrills({
    ...{ run, environment, data, version: OWN_VERSION },
    ...(options.now && { now: options.now }),
    ...(options.drills && { drills: options.drills }),
  });
  for (const { id, found, problem } of results) {
    log(problem ? `✗ ${id}: ${plain(problem)}` : `✓ ${id}: ${found}`);
  }
  const why = drillProblem(data, OWN_VERSION);
  log(why ? `\nNo story may start by itself here. ${plain(why)}` : "\nAll drills went well.");
  return why ? 1 : 0;
}

/** For the makers of Forge, to see if the brief of the agent saves money. */
async function compare(options: LocalOptions, args: string[]): Promise<number> {
  const [file, ...more] = args;
  if (!file || more.length > 0) throw new UsageError();
  const { environment, folder, log, ask, signal, now, agent } = options;
  const { run, data } = parts(options);
  requireAll(await checkComputer({ run, data, environment }));
  const comparison = prepareComparison({ file, folder, data });
  try {
    log(`${WARNING}\n\n${plain(comparisonText(comparison))}`);
    if (!(await ask?.("Start these runs?"))) {
      log(ask ? "Nothing started." : "Nothing started, because nobody can answer here.");
      return 1;
    }
    const results = await runComparison(comparison, {
      ...{ run, environment, data, signal, modelKey: localKey(environment) },
      ...{ ...(now && { now }), ...(agent && { agent }) },
      log: (line) => log(plain(line)),
    });
    log(`\n${plain(resultText(comparison.stories, results))}`);
    return 0;
  } finally {
    removeTree(comparison.root);
  }
}

/** Asks no service, so it costs nothing and works without a network. */
async function check(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length > 1) throw new UsageError();
  const { environment, folder, log } = options;
  const repo = args[0] === undefined ? undefined : repoIn(args[0]);
  const { run, data, list } = parts(options);
  const grants = list.grants();
  const checks: Check[] = [
    ...(await checkComputer({ run, data, environment })),
    ...(repo ? checkRepo({ data, clone: folder, repo, grants }) : []),
  ];
  for (const one of checks) {
    log(isFailed(one) ? `✗ ${plain(checkText(one))}` : `✓ ${one.id}: ${plain(one.found)}`);
  }
  if (repo && !grantFor(grants, repo)) {
    log(`\n${repo} runs in CI, which needs nothing of this. The list is only for local runs.`);
    return 0;
  }
  return checks.some(isFailed) ? 1 : 0;
}

const repoIn = (text: string | undefined) => {
  const repo = repoName.safeParse(text);
  if (!repo.success) throw new UsageError();
  return repo.data;
};

async function allow(options: LocalOptions, args: string[]): Promise<number> {
  const dollars = z.coerce.number().positive().max(10_000);
  const limit = dollars.safeParse(args[1] ?? DEFAULT_DOLLARS);
  if (!limit.success || args.length > 2) throw new UsageError();
  const grant = await askGrant(options, repoIn(args[0]), limit.data);
  if (!grant) return 1;
  options.log(`Allowed. \`forge local forbid ${grant.repo}\` takes it back.`);
  return 0;
}

async function askGrant(options: LocalOptions, repo: string, dollars: number) {
  const { ask, log, now = Date.now } = options;
  log(WARNING);
  log("");
  const question = `Let stories of ${repo} run on this computer, for at most $${dollars} each?`;
  if (!(await ask?.(question))) {
    log(ask ? "Nothing is allowed." : "Nothing is allowed, because nobody can answer here.");
    return undefined;
  }
  const since = new Date(now()).toISOString();
  const grant: Grant = { repo, modes: ["local"], max_usd: dollars, since };
  parts(options).list.setGrant(repo, grant);
  return grant;
}

async function forbid(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length !== 1) throw new UsageError();
  const repo = repoIn(args[0]);
  const { run, list } = parts(options);
  const stopped = await revoke({ run, journal: await runsOf(options), repos: list, repo });
  if (stopped.length > 0) options.log(`Stopped: ${stopped.join(", ")}`);
  options.log(
    `Stories of ${repo} do not run on this computer any more. In CI they start as before, with the label or from \`forge ui\`.`,
  );
  return 0;
}

/** What a person sees before they say yes. The title is untrusted, so it is plain and short. */
export function describe({ repo, workItem, baseBranch, config }: Admitted): string {
  const { agent } = config;
  const limit = "max_usd" in agent ? `$${limitOf(config)}` : "none in dollars";
  const lines = {
    Repo: repo,
    Issue: `#${workItem.issue} ${plain(workItem.title).replace(/\s+/g, " ").slice(0, 200)}`,
    Criteria: workItem.criteria.map(({ id }) => id).join(", "),
    Base: `${baseBranch} at ${workItem.baseSha}`,
    Agent: `${agent.runtime}, ${plain(agent.model)}`,
    Limit: `${limit}${config.review === false ? "" : " with the review"}, ${agent.timeout_minutes} minutes`,
  };
  return Object.entries(lines)
    .map(([name, value]) => `  ${`${name}:`.padEnd(10)} ${value}`)
    .join("\n");
}

/** Asks the person for one run, and claims the story for it. `undefined` when they say no. */
async function approve(options: LocalOptions, args: string[], by: Entry["request"]["by"]) {
  const { environment, folder, log, ask } = options;
  const repo = repoIn(args[0]);
  const number = z.coerce.number().int().positive().safeParse(args[1]);
  if (!number.success || args.length !== 2) throw new UsageError();
  const { run, data, list } = parts(options);
  // The checks that need nobody come first, so a person never agrees to what cannot start.
  requireAll(await checkComputer({ run, data, environment, by }));
  if (!grantFor(list.grants(), repo) && !(await askGrant(options, repo, DEFAULT_DOLLARS))) {
    return undefined;
  }
  const github = await (options.github ?? fromGitHub)(repo);
  const admission = await admitLocal({
    ...{ github, repo, issue: number.data, grants: list.grants() },
  });
  if (!admission.allowed) throw new ExplainedError(admission.reason);
  const { story } = admission;
  // Now, because after the agent it would have cost money for nothing.
  requireEnvironment(data, folder, story.workItem.baseSha);
  log(describe(story));
  log("");
  if (!(await ask?.("Start the agent?"))) {
    log(ask ? "Nothing started." : "Nothing started, because nobody can answer here.");
    return undefined;
  }
  // A person can take long to answer.
  const again = await recheck(story, { github, grants: list.grants() });
  if (!again.allowed) throw new ExplainedError(again.reason);

  const journal = await runsOf(options);
  const lease = await claimStory({ github, journal, story, clone: folder, by });
  return { lease, story };
}

async function previewStory(options: LocalOptions, args: string[]): Promise<number> {
  const approved = await approve(options, args, "command");
  if (!approved) return 1;
  const modelKey = localKey(options.environment);
  return workOn(options, { ...approved, modelKey, source: options.folder });
}

async function queue(options: LocalOptions, args: string[]): Promise<number> {
  const { log, environment } = options;
  const approved = await approve(options, args, "service");
  if (!approved) return 1;
  const { lease } = approved;
  lease.handOver();
  log(`Run ${lease.run} waits for the service, and you can close this terminal.

  See it:  forge local show ${lease.run}
  Stop it: forge local cancel ${lease.run}`);
  const service = createService(parts(options).run, unitFile(environment));
  const { state } = await service.state().catch(() => ({ state: "stopped" }));
  if (state !== "running") {
    log(
      "\nThe service does not run now. Start it with `forge daemon start`, or install it first with `forge daemon install`.",
    );
  }
  return 0;
}

/** Lets the agent work, and says what it left. */
async function workOn(
  options: LocalOptions,
  work: Pick<PreviewOptions, "lease" | "story" | "modelKey" | "source" | "round">,
): Promise<number> {
  const { environment, log, signal, now } = options;
  const { run, data } = parts(options);
  const { lease } = work;
  log(`The agent works in run ${lease.run}. Stop it with Ctrl+C.`);
  let done: Awaited<ReturnType<typeof preview>>;
  try {
    done = await preview({
      ...{ run, environment, data, signal, ...work },
      ...(now && { now }),
      ...(options.agent && { agent: options.agent }),
    });
  } finally {
    lease.release();
  }
  const { record } = done;
  const cost = costText(
    costOf({ costUsd: record.usd, ...(!record.whole && { costIncomplete: true }) }),
  );
  if (!done.ok) {
    log(
      `No patch: ${plain(done.reason)}\n\nCost: ${cost}. The files are in ${workspaceOf(data, done.execution).root}`,
    );
    return signal?.aborted ? 130 : 1;
  }
  const { candidate, patchFile } = done.result;
  log(`
The patch is ready, and no test ran on it yet. Run them with: forge local verify ${done.execution.run}

  Patch:   ${patchFile}
  SHA-256: ${candidate.patch.sha256}
  Changes: ${candidate.paths.length} ${candidate.paths.length === 1 ? "file" : "files"}
  Cost:    ${cost}

Your repo and GitHub are as they were. To look at the patch: git apply --stat ${patchFile}`);
  return 0;
}

/** The journal, after a look at the runs that another process left in the middle. */
async function runsOf(options: LocalOptions): Promise<Journal> {
  const { run, data } = parts(options);
  const journal = openJournal({ data, ...(options.now && { now: options.now }) });
  for (const { execution, reason = "" } of await reconcile({ run, journal })) {
    options.log(`Run ${execution.run}: ${plain(reason)}`);
  }
  return journal;
}

/** A run of this computer, by the number that `forge local preview` gave. */
async function findRun(options: LocalOptions, args: string[]) {
  const number = z.coerce.number().int().positive().safeParse(args[0]);
  if (!number.success || args.length !== 1) throw new UsageError();
  const { data } = parts(options);
  const journal = await runsOf(options);
  const entry = journal.read(number.data);
  if (!entry) throw noRun(number.data);
  const { execution } = entry;
  return { journal, entry, execution, workspace: workspaceOf(data, execution) };
}

async function verify(options: LocalOptions, args: string[]): Promise<number> {
  const { environment, log, signal, now = Date.now } = options;
  const { journal, workspace, execution } = await findRun(options, args);
  const state = stateOf(execution);
  if (state !== "candidate" && state !== "verifying") {
    throw new ExplainedError(
      state === "verified"
        ? `The tests of this run are done. See them with \`forge local show ${execution.run}\`.`
        : `This run is "${state}", so there is no patch to test. Start the story again.`,
    );
  }
  const { run, data } = parts(options);
  requireAll((await checkComputer({ run, data, environment })).filter(({ id }) => id !== "key"));
  const lease = journal.resume(execution.run);
  log("The tests run. Stop them with Ctrl+C.");
  try {
    const done = await proveCandidate({
      ...{ run, environment, data, workspace, lease, signal, now },
      log: (line) => log(plain(line)),
    });
    return showProof(options, done.execution, done.proof);
  } catch (error) {
    if (!signal?.aborted) throw error;
    log("You stopped the tests. The patch is still there, and you can run them again.");
    return 130;
  } finally {
    lease.release();
  }
}

async function publish(options: LocalOptions, args: string[]): Promise<number> {
  const { log, ask } = options;
  const { journal, workspace, execution, entry } = await findRun(options, args);
  const { run, repository } = execution;
  const state = stateOf(execution);
  if (state === "published") {
    log(`This run is pull request #${entry.publication?.pull} already.`);
    return askCi(options, journal, run);
  }
  if (state !== "verified" && state !== "publishing") {
    throw new ExplainedError(
      `Run ${run} is "${state}". Only a run whose tests ran can be published.`,
    );
  }
  const { candidate, patchFile } = loadCandidate(workspace, execution);
  showProof(options, execution, localProof(workspace, execution));
  log(`
  Patch file:  ${patchFile}
  Files:       ${plain(candidate.paths.slice(0, 20).join(", "))}${candidate.paths.length > 20 ? ` and ${candidate.paths.length - 20} more` : ""}
`);
  const patch = candidate.patch.sha256;
  const question = `Did you read the patch ${patch.slice(0, 12)}…, and may Forge open a draft pull request with it in ${repository}? If the repo has the workflow for it, CI tests it then.`;
  if (!(await ask?.(question))) {
    log(ask ? "Nothing is published." : "Nothing is published, because nobody can answer here.");
    return 1;
  }
  const lease = journal.resume(run);
  try {
    const { list } = parts(options);
    const pull = await publishRun({
      ...{ lease, workspace, approved: patch, grants: list.grants(), ask },
      github: await (options.github ?? fromGitHub)(repository),
      ...(await (options.publisher ?? publisherOf)(repository)),
    });
    log(`Pull request #${pull} is there. It says that its tests ran on this computer, not in CI.`);
  } finally {
    lease.release();
  }
  return askCi(options, journal, run);
}

/** Lets CI test what is published. When that goes wrong, the pull request stays. */
async function askCi(options: LocalOptions, journal: Journal, run: number): Promise<number> {
  const { log, wait: pause = wait } = options;
  const lease = journal.resume(run);
  try {
    const { api } = await (options.publisher ?? publisherOf)(lease.get().repository);
    const found = await verifyInCi(lease, api, pause);
    log(
      found
        ? `CI tests this commit: ${found.url}\nForge merges the pull request only after that went well.`
        : "CI does not test it again, because the repo has no workflow for that. `forge init --verify` adds it.",
    );
    return 0;
  } catch (error) {
    if (!(error instanceof ExplainedError)) throw error;
    log(`The pull request is there, but CI may not test it. ${error.message}`);
    log(`To ask again: forge local publish ${run}`);
    return 1;
  } finally {
    lease.release();
  }
}

/** What the runs of both places say, side by side. Nothing leaves this computer. */
async function measure(options: LocalOptions, args: string[]): Promise<number> {
  const { log, api = createApi({ token: ghToken }), now = Date.now } = options;
  const { data } = parts(options);
  const at = args.indexOf("--days");
  const days = at < 0 ? 30 : Number(args[at + 1]);
  const names = at < 0 ? args : args.toSpliced(at, 2);
  const repos = [...new Set(names.map((name) => repoName.safeParse(name).data?.toLowerCase()))];
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new UsageError();
  const known = repos.filter((repo) => repo !== undefined);
  if (known.length === 0 || known.length < repos.length) throw new UsageError();
  const to = now();
  const ci = await readCiRuns(api, known, days, to);
  const here = localRuns(openJournal({ data, now }).runs(), known, to - days * 86_400_000);
  const ways = summarizeWays([...ci.runs, ...here]);
  log(`${known.join(", ")}: stories that changed in the last ${days} days`);
  for (const way of ways) log(`\n${wayText(way)}`);
  if (ways.length === 0) log("\nThere is no run yet.");
  for (const { repo, error } of ci.problems) log(`\nWithout the runs in CI of ${repo}: ${error}`);
  if (!ci.complete) log("\nGitHub had more than Forge read, so the numbers of CI are too low.");
  log("\nForge only read these numbers, and sent them nowhere.");
  return ci.problems.length > 0 ? 1 : 0;
}

async function show(options: LocalOptions, args: string[]): Promise<number> {
  const { workspace, execution, entry } = await findRun(options, args);
  const state = stateOf(execution);
  if (!hasFiles(parts(options).data, execution)) {
    options.log(`${lineOf(entry)}\n  Its files are deleted.`);
    return 0;
  }
  if (state === "verified") return showProof(options, execution, localProof(workspace, execution));
  options.log(lineOf(entry));
  if (state === "candidate") {
    const { patchFile } = loadCandidate(workspace, execution);
    options.log(
      `  Patch: ${patchFile}\n  No test ran on it yet: forge local verify ${execution.run}`,
    );
  }
  return 0;
}

async function cancel(options: LocalOptions, args: string[]): Promise<number> {
  const { journal, execution } = await findRun(options, args);
  const { run } = parts(options);
  options.log(lineOf(await cancelRun({ run, journal, id: execution.run })));
  return 0;
}

/** Only a person can say that the agent may cost money again. */
async function retry(options: LocalOptions, args: string[]): Promise<number> {
  const { log, ask } = options;
  const { journal, execution, entry } = await findRun(options, args);
  const { run: id } = execution;
  const state = stateOf(execution);
  if (state !== "interrupted") {
    throw new ExplainedError(`Run ${id} is "${state}". Only a run that was interrupted can go on.`);
  }
  const { story, modelKey, source } = await storyAgain(options, entry);
  log(describe(story));
  const { limit } = entry.budget;
  const question = `The first try may have cost up to $${limit}. Pay for another one, for at most $${limit} more?`;
  if (!(await ask?.(question))) {
    log(ask ? "Nothing started." : "Nothing started, because nobody can answer here.");
    return 1;
  }
  const lease = journal.resume(id);
  lease.again();
  return workOn(options, { lease, story, modelKey, source });
}

/** What a run needs before a model works for it again. It must still be the approved story. */
async function storyAgain(options: LocalOptions, entry: Entry) {
  const { environment } = options;
  const { run, data, list } = parts(options);
  requireAll(await checkComputer({ run, data, environment }));
  const github = await (options.github ?? fromGitHub)(entry.execution.repository);
  const story = await sameStory({ github, grants: list.grants(), entry });
  return { story, modelKey: localKey(environment), source: entry.request.clone };
}

async function review(options: LocalOptions, args: string[]): Promise<number> {
  const { environment, log, ask, signal, agent } = options;
  const { journal, workspace, execution, entry } = await findRun(options, args);
  const { run: id } = execution;
  requireVerified(execution);
  if (!asksReview(workspace, execution)) {
    throw new ExplainedError("forge.yml does not ask for a review. Set `review` there first.");
  }
  const { review: before } = localProof(workspace, execution);
  if (before && "verdicts" in before.result) {
    throw new ExplainedError(`This patch has a review. See it with \`forge local show ${id}\`.`);
  }
  const left = remainingOf(entry);
  if (!left) throw new ExplainedError(nothingLeft(entry));
  const { modelKey } = await storyAgain(options, entry);
  if (!(await ask?.(`Let a second agent judge the patch, for at most ${dollars(left)}?`))) {
    log(ask ? "Nothing started." : "Nothing started, because nobody can answer here.");
    return 1;
  }
  const { run, data } = parts(options);
  const lease = journal.resume(id);
  try {
    log("The reviewer works. Stop it with Ctrl+C.");
    await reviewCandidate({
      ...{ run, environment, data, workspace, lease, modelKey, signal, ...(agent && { agent }) },
    });
  } finally {
    lease.release();
  }
  return showProof(options, lease.get(), localProof(workspace, lease.get()));
}

/** One more round. What the person wrote comes first, and then what the tests and the review say. */
async function revise(options: LocalOptions, [number = "", ...words]: string[]): Promise<number> {
  const { log, ask } = options;
  const { journal, workspace, execution, entry } = await findRun(options, [number]);
  const { run: id, round } = execution;
  requireVerified(execution);
  const proof = localProof(workspace, execution);
  const wish = words.join(" ").trim().slice(0, 2_000);
  const findings = [...(wish ? [`A person asks for this: ${wish}`] : []), ...proof.open];
  if (findings.length === 0) {
    throw new ExplainedError(
      `Nothing is open. To change something, say what: forge local revise ${id} "Use the blue button"`,
    );
  }
  log(
    `Still open:\n${findings.map((one) => `  - ${plain(one).replace(/\n/g, "\n    ")}`).join("\n")}\n`,
  );
  if (round >= MAX_ROUNDS) {
    throw new ExplainedError(
      `This run had its ${MAX_ROUNDS} rounds, so no other one starts. Finish it by hand, or make the story clearer and start it again.`,
    );
  }
  const { budget } = entry;
  const { work } = loadCandidate(workspace, execution);
  const cost = addCosts([costOf(work), ...(proof.review ? [costOf(proof.review)] : [])]);
  const left = remainingOf(entry);
  const { later_rounds: later } = baseConfig(workspace, execution);
  const next = nextRound({
    ...{ budget: budget.limit, findings, stronger: later !== undefined },
    // What this round cost is not in the rest any more.
    ...{ left: (left ?? 0) + cost.usd, costs: [{ usd: cost.usd, whole: left !== undefined }] },
  });
  if (!next || next === "too_little") throw new ExplainedError(nothingLeft(entry));
  const { story, modelKey, source } = await storyAgain(options, entry);
  const question = `Let the agent work on this, for at most ${dollars(shareOf(next.left, proof.review !== undefined))}? The proof of now does not count after that.`;
  if (!(await ask?.(question))) {
    log(ask ? "Nothing started." : "Nothing started, because nobody can answer here.");
    return 1;
  }
  const lease = journal.resume(id);
  return workOn(options, { lease, story, modelKey, source, round: next });
}

const dollars = (usd: number) => `$${usd.toFixed(2)}`;
const nothingLeft = ({ budget: { limit, spent, whole } }: Entry) =>
  whole
    ? `No agent starts, because ${dollars(Math.max(0, limit - spent))} of $${limit} is left, which is too little. What is open stays as it is, and a person has to look now.`
    : "No agent starts, because nobody knows what this run cost, so nobody knows what is left. A person has to look now.";

function requireVerified(execution: Execution) {
  const state = stateOf(execution);
  if (state === "verified") return;
  throw new ExplainedError(
    state === "candidate"
      ? `No test ran on this patch yet. Run them first: forge local verify ${execution.run}`
      : `Run ${execution.run} is "${state}". This needs a run whose tests ran, and that is not published.`,
  );
}

async function clean(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError();
  const { data } = parts(options);
  const now = (options.now ?? Date.now)();
  const removed = cleanUp({ data, journal: await runsOf(options), now });
  options.log(
    removed.length > 0
      ? `The files of these runs are gone: ${removed.join(", ")}`
      : "Nothing to do.",
  );
  return 0;
}

async function list(options: LocalOptions, args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError();
  const journal = await runsOf(options);
  const runs = journal.runs();
  options.log(runs.length > 0 ? runs.map(lineOf).join("\n") : "There are no runs yet.");
  for (const file of journal.quarantined) {
    options.log(`A damaged record does not count any more. It is kept in ${file}`);
  }
  return 0;
}

function lineOf({ execution, budget, reason }: Entry): string {
  const { run, repository, issue } = execution;
  const cost = `$${budget.spent.toFixed(2)}${budget.whole ? "" : " or more"} of $${budget.limit}`;
  const why = reason ? `. ${plain(reason).replace(/\s+/g, " ").slice(0, 200)}` : "";
  return `${run}  ${repository}#${issue}  ${stateOf(execution)}, ${cost}${why}`;
}

const MARKS = { proven: "✅ proven", failed: "❌ failed", no_proof: "⚠️ no proof" };

function showProof({ log }: LocalOptions, execution: Execution, proof: LocalProof): number {
  const { criteria, failed, evidence, file, missing, review } = proof;
  const { repository, issue, run, baseSha } = execution;
  log(`
Local evidence, not from CI. No CI ran on this patch.

${criteria.map(({ id, status, text }) => `  ${MARKS[status]}  ${id} ${plain(text).replace(/\s+/g, " ").slice(0, 100)}`).join("\n")}

  Source:      ${repository}#${issue}, run ${run}
  Base:        ${baseSha}
  Patch:       ${evidence?.patch ?? "unknown"}
  Environment: ${evidence?.fingerprint ?? "unknown"}
  Proof:       ${file}`);
  if (review && "verdicts" in review.result) {
    const lines = review.result.verdicts.map(
      ({ id, verdict, reason }) =>
        `  ${verdict === "accepted" ? "✅ accepted" : "❌ not accepted"}  ${id} ${plain(reason).replace(/\s+/g, " ").slice(0, 300)}`,
    );
    log(`\nReview by a second agent, which can be wrong too:\n\n${lines.join("\n")}`);
  }
  if (missing.length === 0) return 0;
  if (failed) log(`\nNot a success. Stage "${failed.stage}": ${plain(failed.reason)}`);
  log(`\nNot complete:\n${missing.map((one) => `  - ${plain(one)}`).join("\n")}`);
  if (review && "problem" in review.result) log(`\nTo get a review: forge local review ${run}`);
  if (proof.open.length > 0) log(`\nTo work on it once more: forge local revise ${run}`);
  return 1;
}
