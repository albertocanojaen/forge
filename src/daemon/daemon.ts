import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ExplainedError } from "../core/failure.js";
import { createApi } from "../github/api.js";
import { decide } from "../github/autopilot.js";
import type { SpentHere } from "../github/budget.js";
import { createStarter } from "../github/starter.js";
import { readStories } from "../github/stories.js";
import { createAdmissionGitHub } from "../local/admission.js";
import { countHere, spentHere } from "../local/desk.js";
import { openJournal } from "../local/journal.js";
import { createPlaces, type Places } from "../local/places.js";
import { createQueue } from "../local/queue.js";
import { createUnattended } from "../local/unattended.js";
import { ghToken } from "../server/login.js";
import { configFile, createRepoList, dataFolder } from "../server/repo-list.js";
import { createUpdater, OWN_VERSION } from "../update.js";
import { createAutopilot } from "./autopilot.js";
import { createRun, plain, type Run } from "./run.js";
import { writeRunning } from "./running.js";
import {
  createService,
  notInstalled,
  type Service,
  unitFile,
  unitText,
  userEnvironment,
} from "./service.js";
import { createWatch, textOf } from "./watch.js";
import {
  endKeepAwake,
  existsScript,
  isSafeName,
  keepAwakeTask,
  powershell,
  registerScript,
  unregisterScript,
} from "./windows-task.js";

const USAGE = "Usage: forge daemon install | start | stop | status | logs | uninstall";
const ROUND_SECONDS = 300;
/** It reads only files of this computer, unless a story waits. */
const QUEUE_SECONDS = 5;

export type DaemonOptions = {
  args: string[];
  environment: NodeJS.ProcessEnv;
  log: (line: string) => void;
  /** Leave it out when nobody can answer. Then nothing changes in Windows. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
  run?: Run;
  user?: string;
  /** Is there while systemd runs as the first program. */
  systemd?: string;
  wait?: (ms: number) => Promise<unknown>;
};

export const systemService = (environment: NodeJS.ProcessEnv): Service =>
  createService(createRun(userEnvironment(environment)), unitFile(environment));

/** `forge daemon …`. Gives the exit code. */
export async function daemon(options: DaemonOptions): Promise<number> {
  const { args, environment, log } = options;
  const run = options.run ?? createRun(userEnvironment(environment));
  const service = createService(run, unitFile(environment));
  const [command, ...rest] = args;
  try {
    if (rest.length > 0) throw new ExplainedError(USAGE);
    switch (command) {
      case "run":
        return await watchForever(environment, log);
      case "install":
        return await install(options, run, service);
      case "uninstall":
        return await uninstall(options, run, service);
      case "start":
      case "stop":
        await service.change(command);
        log(
          command === "start"
            ? "Forge is running."
            : "Forge is stopped, until the next start of WSL.",
        );
        return 0;
      case "status": {
        const { installed, state, since } = await service.state();
        if (!installed) throw notInstalled();
        log(`Forge: ${state}${since && ` since ${since}`}`);
        log(await windowsStatus(options, run));
        const data = dataFolder(environment);
        const { version, isOld } = await createUpdater({ run, service, data }).serviceVersion();
        if (state === "running") {
          log(`Version: ${version ?? "older than 0.1.0-beta.5"}, installed: ${OWN_VERSION}`);
          if (isOld) log("Run `forge daemon install` to start it with the installed version.");
        }
        return state === "running" ? 0 : 1;
      }
      case "logs":
        if (!(await service.state()).installed) throw notInstalled();
        log((await service.log(200)) || "The log is empty.");
        return 0;
      default:
        throw new ExplainedError(USAGE);
    }
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function taskOf({ environment, user = userInfo().username }: DaemonOptions) {
  const distro = environment.WSL_DISTRO_NAME ?? "";
  return isSafeName(distro) && isSafeName(user) ? keepAwakeTask(distro, user) : undefined;
}

async function install(options: DaemonOptions, run: Run, service: Service): Promise<number> {
  const { environment, log, ask, systemd = "/run/systemd/system", wait = sleep } = options;
  const { user = userInfo().username } = options;
  if (!environment.WSL_DISTRO_NAME) {
    throw new ExplainedError("`forge daemon` works only in WSL2. Use `forge ui` here.");
  }
  if (!existsSync(systemd)) {
    throw new ExplainedError(`This WSL runs without systemd, so nothing was changed.

1. Add these lines to /etc/wsl.conf:

[boot]
systemd=true

2. Run "wsl.exe --shutdown" in PowerShell. It stops everything that runs in WSL.
3. Open WSL and run "forge daemon install" again.`);
  }
  // Checked before the first change.
  const cli = join(import.meta.dirname, "../cli.js");
  const text = unitText({ node: process.execPath, cli, environment });

  // Without this, systemd runs the services of a person only while that person has a session.
  // With the name, because a shell of WSL often has no session to take it from.
  const linger = await run("loginctl", ["enable-linger", user]);
  if (linger.code !== 0) {
    throw new ExplainedError(
      `systemd may not start your services by itself: ${plain(linger.stderr) || "no reason given"}. Run "sudo loginctl enable-linger ${user}" and then "forge daemon install" again.`,
    );
  }
  for (let i = 0; i < 20; i++) {
    if ((await run("systemctl", ["--user", "show-environment"])).code === 0) break;
    await wait(250);
  }
  await service.install(text);
  log(`Forge runs as a service of systemd (${service.file}).`);

  const task = taskOf(options);
  if (!task) {
    log(
      "The name of this distro or user is not usual, so Forge makes no Windows task. WSL stops when you close its last terminal.",
    );
    return 0;
  }
  log(`
WSL stops when its last terminal closes, and Forge with it. This Windows task prevents that:

  Name:    ${task.name}
  When:    you sign in to Windows, and once now
  Runs:    ${task.program} ${task.args}

WSL then keeps its memory while you are signed in. "forge daemon uninstall" removes the task.
`);
  if (!(await ask?.("Create this task in Windows?"))) {
    log(
      `Not created${ask ? "" : ", because nobody can answer here"}. Forge runs while WSL is open.`,
    );
    return 0;
  }
  // The one of an earlier install.
  await endKeepAwake(run, user);
  const result = await powershell(run, registerScript(task));
  if (result.problem !== undefined) {
    throw new ExplainedError(
      `Windows did not create the task: ${result.problem}\nForge runs while WSL is open. To create the task yourself, run this in PowerShell as administrator:\n\n${registerScript(task)}`,
    );
  }
  log("Created. Forge now starts when you sign in to Windows.");
  return 0;
}

async function uninstall(options: DaemonOptions, run: Run, service: Service): Promise<number> {
  const { log, user = userInfo().username } = options;
  log((await service.uninstall()) ? "The service is removed." : "There was no service of Forge.");
  const task = taskOf(options);
  if (task) {
    const result = await powershell(run, unregisterScript(task));
    if (result.problem !== undefined) {
      throw new ExplainedError(
        `Windows did not remove the task "${task.name}": ${result.problem}\nDelete it in the Task Scheduler of Windows.`,
      );
    }
    await endKeepAwake(run, user);
    log(
      result.output === "removed" ? "The Windows task is removed." : "There was no Windows task.",
    );
  }
  log(
    `Your services can still run without a session. If you do not need that, run "loginctl disable-linger ${user}".`,
  );
  return 0;
}

async function windowsStatus(options: DaemonOptions, run: Run): Promise<string> {
  const task = taskOf(options);
  const answer = task && (await powershell(run, existsScript(task)));
  if (answer?.output === "yes") return "Windows task: there, so Forge starts when you sign in";
  if (answer?.output === "no") return "Windows task: none, so Forge stops with the last terminal";
  return "Windows task: unknown";
}

async function watchForever(
  environment: NodeJS.ProcessEnv,
  log: DaemonOptions["log"],
): Promise<never> {
  const api = createApi({ token: ghToken });
  const list = createRepoList(configFile(environment));
  const round = createWatch({
    repos: list.read,
    stories: (repo) => readStories(api, repo),
    log,
  });
  const data = dataFolder(environment);
  const spent: SpentHere = (repos, since) => spentHere(openJournal({ data }).runs(), repos, since);
  const starter = createStarter({
    ...{ api, spent },
    here: (repos) => countHere(openJournal({ data }), repos),
  });
  const startNext = createAutopilot({
    settings: list.autopilots,
    decide: (settings) => decide(api, settings, Date.now(), list.groupOf(settings.repo), spent),
    start: async (repo, { number, digest }) =>
      (await starter.start([{ repo, number, digest, alone: true }], list.groupOf))[0],
    stop: (repo) => list.setAutopilot(repo, (old) => old && { ...old, stopped: true }),
    log,
  });
  writeRunning(data, OWN_VERSION);
  log(`Forge ${OWN_VERSION} started`);
  const { groupOf } = list;
  void runQueue(environment, log, list, createPlaces({ ...{ api, groupOf, spent }, ...starter }));
  for (;;) {
    await round();
    await startNext();
    await sleep(ROUND_SECONDS * 1_000);
  }
}

/** Next to the watch, because a local run can take longer than its rounds. */
async function runQueue(
  environment: NodeJS.ProcessEnv,
  log: DaemonOptions["log"],
  list: ReturnType<typeof createRepoList>,
  places: Places,
): Promise<never> {
  const data = dataFolder(environment);
  const api = createApi({ token: ghToken });
  const queue = createQueue({
    unattended: createUnattended({ api, data, version: OWN_VERSION, repos: list }),
    ...{ run: createRun(userEnvironment(environment)), data },
    ...{ environment, grants: list.grants, workers: list.workers, places, log },
    github: async (repo) => createAdmissionGitHub({ api, repo, token: await ghToken() }),
  });
  await queue.begin().catch((error: unknown) => log(`Local runs: ${textOf(error)}`));
  for (;;) {
    await queue.round();
    await sleep(QUEUE_SECONDS * 1_000);
  }
}
