#!/usr/bin/env node
import { implementJob } from "./agent/implement-job.js";
import { reviewJob } from "./agent/review-job.js";
import { check } from "./check.js";
import { COMMANDS } from "./core/commands.js";
import { withoutCommands } from "./core/failure.js";
import { daemon, systemService } from "./daemon/daemon.js";
import { createRun } from "./daemon/run.js";
import { userEnvironment } from "./daemon/service.js";
import { exportNumbers } from "./export.js";
import { admitJob } from "./github/admit-job.js";
import { createApi } from "./github/api.js";
import { boardJob } from "./github/board-job.js";
import { concludeJob } from "./github/conclude-job.js";
import { gateJob } from "./github/gate-job.js";
import { publishJob } from "./github/publish-job.js";
import { reportJob } from "./github/report-job.js";
import { readRun } from "./github/starter.js";
import { harness } from "./harness.js";
import { askInTerminal, init, packedCommit } from "./init.js";
import { local } from "./local/command.js";
import { replayStories } from "./replay.js";
import { judgeJob } from "./report/judge-job.js";
import { packagesJob } from "./report/packages-job.js";
import { toolsHere, verifyJob } from "./report/verify-job.js";
import { ghToken } from "./server/login.js";
import { configFile, createRepoList, dataFolder } from "./server/repo-list.js";
import { startUi } from "./server/ui.js";
import { createUpdater, OWN_VERSION, UPDATE_MS, update } from "./update.js";

const HELP = `Usage: forge <command>

Commands:
${Object.entries(COMMANDS)
  .map(([name, description]) => `  ${name.padEnd(10)} ${description}`)
  .join("\n")}

Options:
  -h, --help     Show this help
  -v, --version  Show the version
`;

const [command, ...args] = process.argv.slice(2);
// The reader can stop early, such as in "forge daemon logs | head".
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit();
});
const print = (line: string) => process.stdout.write(`${line}\n`);
const ask = process.stdin.isTTY && process.stdout.isTTY ? askInTerminal : undefined;
/** Only for the commands that Forge itself gives to the runner. */
const raw = (line: string) => process.stderr.write(`${line}\n`);
/** The jobs log text of issues, agents and repos. */
const log = (line: string) => raw(withoutCommands(line));

const isHelp = (word: string | undefined) => word === "--help" || word === "-h";

// The harness has a help of its own.
if (isHelp(command) || (command !== "harness" && isHelp(args[0]))) {
  process.stdout.write(HELP);
} else if (command === "--version" || command === "-v") {
  print(OWN_VERSION);
} else if (command === "init") {
  process.exitCode = await init({
    args,
    folder: process.cwd(),
    log: print,
    ask,
  });
} else if (command === "harness") {
  const api = createApi({ token: ghToken });
  process.exitCode = await harness({ args, folder: process.cwd(), log: print, ask, api });
} else if (command === "ui") {
  // The server keeps the process alive.
  const server = await startUi({ args, log: print });
  if (!server) process.exitCode = 1;
} else if (command === "daemon") {
  process.exitCode = await daemon({ args, environment: process.env, log: print, ask });
} else if (command === "local") {
  // The first Ctrl+C ends the worker, and what is left says so. The second one ends Forge.
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(name, () => stop.abort());
  }
  const folder = process.cwd();
  const { signal } = stop;
  process.exitCode = await local({
    args,
    environment: process.env,
    folder,
    log: print,
    ask,
    signal,
  });
} else if (command === "update") {
  const { env } = process;
  const api = createApi({ token: ghToken });
  process.exitCode = await update({
    args,
    log: print,
    ask,
    updater: createUpdater({
      run: createRun(userEnvironment(env), UPDATE_MS),
      service: systemService(env),
      data: dataFolder(env),
    }),
    repos: createRepoList(configFile(env)).read,
    sourceOf: async (repo) => (await readRun(api, repo)).forge,
    commit: packedCommit,
  });
} else if (command === "check") {
  process.exitCode = check({
    args,
    folder: process.cwd(),
    log: (line) => print(withoutCommands(line)),
  });
} else if (command === "replay") {
  const api = createApi({ token: ghToken });
  process.exitCode = await replayStories({
    args,
    api,
    log: (line) => print(withoutCommands(line)),
  });
} else if (command === "export") {
  process.exitCode = await exportNumbers({
    args,
    folder: process.cwd(),
    api: createApi({ token: ghToken }),
    log: (line) => print(withoutCommands(line)),
  });
} else if (command === "gate") {
  process.exitCode = await gateJob(process.env, log);
} else if (command === "implement") {
  process.exitCode = await implementJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "packages") {
  process.exitCode = await packagesJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "publish") {
  process.exitCode = await publishJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "verify") {
  process.exitCode = await verifyJob({
    environment: process.env,
    folder: process.cwd(),
    log,
    toRunner: raw,
    tools: toolsHere,
  });
} else if (command === "review") {
  process.exitCode = await reviewJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "judge") {
  process.exitCode = judgeJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "report") {
  process.exitCode = await reportJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "admit") {
  process.exitCode = await admitJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "conclude") {
  process.exitCode = await concludeJob({ environment: process.env, folder: process.cwd(), log });
} else if (command === "board") {
  await boardJob({ environment: process.env, log });
} else {
  if (command === undefined) {
    process.stderr.write(`Error: no command given.\n\n${HELP}`);
  } else {
    process.stderr.write(
      `Error: unknown command "${command}". Run "forge --help" to see the commands.\n`,
    );
  }
  process.exitCode = 2;
}
