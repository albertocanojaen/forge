import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { stateOf } from "./core/execution.js";
import { ExplainedError } from "./core/failure.js";
import { INIT_PATHS } from "./core/init.js";
import {
  compareVersions,
  isVersion,
  NPM_NAME,
  newestFor,
  notesUrl,
  type ServiceVersion,
  type VersionState,
} from "./core/version.js";
import { plain, type Run } from "./daemon/run.js";
import { readRunning } from "./daemon/running.js";
import type { Service } from "./daemon/service.js";
import type { ForgeSource } from "./github/checks.js";
import { openJournal } from "./local/journal.js";
import { isBusy } from "./local/recovery.js";

const PACKAGE = join(import.meta.dirname, "..");
const TAGS = `https://registry.npmjs.org/-/package/${NPM_NAME.replace("/", "%2f")}/dist-tags`;

/** The version in the files of a Forge, which can be newer than the process that asks. */
export function installedVersion(folder = PACKAGE): string {
  const text = readFileSync(join(folder, "package.json"), "utf8");
  return z.object({ version: z.string() }).parse(JSON.parse(text)).version;
}
/** Read at the start, before an update can change the files. The jobs in CI do not need it. */
export const OWN_VERSION = ((): string => {
  try {
    return installedVersion();
  } catch {
    return "unknown";
  }
})();

/** npm gets the package and those that it needs. */
export const UPDATE_MS = 300_000;

export type UpdaterOptions = {
  /** It must give npm some minutes. */
  run: Run;
  service: Service;
  /** The folder with the data of Forge. */
  data: string;
  fetch?: typeof fetch;
  /** Where this Forge is. */
  folder?: string;
  node?: string;
  wait?: (ms: number) => Promise<unknown>;
};
export type Updater = ReturnType<typeof createUpdater>;

/** Looks for a newer Forge, and puts it in the place of this one. */
export function createUpdater(options: UpdaterOptions) {
  const { run, service, data, folder = PACKAGE, node = process.execPath } = options;
  const { fetch: send = fetch, wait = sleep } = options;
  const own = join(dirname(node), "npm");
  // The npm of the same Node, because each Node has its own global packages.
  const npm = existsSync(own) ? own : "npm";
  const installed = () => installedVersion(folder);

  /** Another way to install it has its own way to update it. */
  async function requireNpm(): Promise<void> {
    const { code, stdout } = await run(npm, ["root", "--global"]);
    try {
      const place = join(stdout.trim(), NPM_NAME);
      if (code === 0 && realpathSync(place) === realpathSync(folder)) return;
    } catch {
      // There is no such folder.
    }
    throw new ExplainedError(
      `This Forge is in ${folder}, and npm did not install it there for all folders. Update it in the way that you installed it, or run \`npm install --global ${NPM_NAME}@beta\`.`,
    );
  }

  /** The new version would start in the middle of work that costs money. */
  function requireQuiet(): void {
    if (!existsSync(join(data, "journal"))) return;
    const journal = openJournal({ data });
    const busy = journal
      .runs()
      .find((one) => isBusy(one) && (journal.isAlive(one) || stateOf(one.execution) === "queued"));
    if (!busy) return;
    const { run: id, repository, issue } = busy.execution;
    throw new ExplainedError(
      `Run ${id} works on ${repository}#${issue} or waits for it, so nothing was updated. Wait for it, or stop it with \`forge local cancel ${id}\`.`,
    );
  }

  async function serviceVersion(): Promise<ServiceVersion> {
    const { state, pid } = await service.state();
    const running = state === "running";
    const version = running && pid ? readRunning(data, pid) : undefined;
    return { running, version, isOld: running && version !== installed() };
  }

  /** The newest version, or `undefined` when this one is. Asks only npm, and tells it nothing. */
  async function newest(): Promise<string | undefined> {
    try {
      const response = await send(TAGS, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`the answer was ${response.status}`);
      const tags = z.record(z.string(), z.string()).parse(await response.json());
      return newestFor(installed(), tags);
    } catch {
      throw new ExplainedError(
        "Forge could not ask npm for the newest version. Check the connection and try again.",
      );
    }
  }

  /** Lets the service go on with the installed files, and gives what runs then. */
  async function restart(): Promise<ServiceVersion> {
    await service.change("restart");
    // It writes its version first. systemd starts one that stops at once again after half a
    // minute, so this sees that too.
    await wait(3_000);
    return serviceVersion();
  }

  return {
    installed,
    restart,
    newest,
    /** For the page. What does not work is a part of the answer, so the rest still shows. */
    async look(): Promise<VersionState> {
      const state = { own: OWN_VERSION, installed: installed(), service: await serviceVersion() };
      let version: string | undefined;
      try {
        version = await newest();
        if (!version) return state;
        await requireNpm();
        requireQuiet();
        return { ...state, newest: version, notes: notesUrl(version) };
      } catch (error) {
        if (!(error instanceof ExplainedError)) throw error;
        const more = version && { newest: version, notes: notesUrl(version) };
        return { ...state, ...more, problem: error.message };
      }
    },
    serviceVersion,
    requireNpm,
    requireQuiet,
    /** Installs a version, and lets a service that runs go on with it. */
    async update(version: string): Promise<ServiceVersion> {
      if (!isVersion(version)) {
        throw new ExplainedError('A version looks like "0.1.0" or "0.1.0-beta.4".');
      }
      await requireNpm();
      requireQuiet();
      const before = installed();
      const back = `forge update ${before}`;
      const { running } = await serviceVersion();
      const exact = `${NPM_NAME}@${version}`;
      const { code, stderr } = await run(npm, ["install", "--global", exact]);
      let now: string | undefined;
      try {
        now = installed();
      } catch {
        // npm stopped in the middle.
      }
      if (code !== 0 || now !== version) {
        const why = plain(stderr).slice(-1_000) || "npm gave no reason";
        const rest =
          now === before
            ? `Forge ${before} is still there.`
            : `Run \`npm install --global ${NPM_NAME}@${before}\` to go back.`;
        throw new ExplainedError(`npm did not install ${exact}: ${why}\n${rest}`);
      }
      if (!running) return serviceVersion();
      const after = await restart();
      if (!after.running) {
        throw new ExplainedError(
          `Forge ${version} is installed, but its service does not run. See \`forge daemon logs\`. To go back, run \`${back}\`, or \`npm install --global ${NPM_NAME}@${before}\` and \`forge daemon install\`.`,
        );
      }
      return after;
    },
  };
}

export type UpdateOptions = {
  args: string[];
  log: (line: string) => void;
  /** Leave it out when nobody can answer. Then nothing changes. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
  updater: Updater;
  repos: () => string[];
  /** The Forge that the workflow of a repo uses. */
  sourceOf: (repo: string) => Promise<ForgeSource>;
  /** The commit of the installed package. */
  commit: () => string;
};

/** `forge update [VERSION]`. */
export async function update(options: UpdateOptions): Promise<number> {
  const { args, log, ask, updater } = options;
  try {
    const [wanted, ...rest] = args;
    if (rest.length > 0 || wanted?.startsWith("-") || (wanted && !isVersion(wanted))) {
      throw new ExplainedError(
        "Usage: forge update [VERSION], such as `forge update 0.1.0-beta.4`",
      );
    }
    const current = updater.installed();
    const version = wanted ?? (await updater.newest());
    if (version && version !== current) {
      await updater.requireNpm();
      updater.requireQuiet();
      const isBack = isVersion(current) && compareVersions(version, current) < 0;
      const name = isBack ? "Older:    " : "New:      ";
      log(`Installed:  ${current}\n${name}  ${version}\nNotes:      ${notesUrl(version)}\n`);
      const { running } = await updater.serviceVersion();
      const also = running ? " and start the service again" : "";
      if (!(await ask?.(`Install Forge ${version}${also}?`))) {
        log(ask ? "Nothing changed." : "Nothing changed, because nobody can answer here.");
        return 1;
      }
      const service = await updater.update(version);
      log(`Forge ${version} is installed.${service.running ? " The service runs it too." : ""}`);
      if (isBack) {
        log(
          `To come back: npm install --global ${NPM_NAME}@${current}, and then \`forge daemon install\` if you use the service.`,
        );
      }
      log("A page of `forge ui` that is open still runs the old one. Stop it and start it again.");
    } else {
      log(`Forge ${current} is the ${wanted ? "installed" : "newest"} version.`);
      const service = await updater.serviceVersion();
      if (service.isOld) {
        log(`${oldService(service)} Run \`forge daemon install\` to start it with this one.`);
      }
    }
    await listOldRepos(options);
    return 0;
  } catch (error) {
    if (!(error instanceof ExplainedError)) throw error;
    log(`Error: ${error.message}`);
    return 1;
  }
}

export const oldService = ({ version }: ServiceVersion) =>
  `The service still runs ${version ? `Forge ${version}` : "an older version"}.`;

/** Each repo keeps its Forge until a person merges another one, so this only says it. */
async function listOldRepos({ repos, sourceOf, commit, log }: UpdateOptions): Promise<void> {
  const own = commit();
  // A Forge from its source has no commit to compare with.
  if (!own) return;
  const found = await Promise.all(
    repos().map(async (repo) => {
      try {
        const { ref } = await sourceOf(repo);
        return ref === own ? [] : [`  ${repo}`];
      } catch (error) {
        if (error instanceof ExplainedError)
          return [`  ${repo} (not known: ${plain(error.message)})`];
        throw error;
      }
    }),
  );
  const list = found.flat();
  if (list.length === 0) return;
  log(
    `\nThese repos use another Forge in their workflow (${INIT_PATHS.workflow}). They keep it until you change it:\n${list.join("\n")}\nOpen "Configuration" of the repo in \`forge ui\`, or run \`forge init\` in its folder, and merge the change.`,
  );
}
