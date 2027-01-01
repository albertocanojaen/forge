import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { extname, join, sep } from "node:path";
import { createAdaptorServer, type ServerType } from "@hono/node-server";
import { type Connections, createConnections } from "../agent/connections.js";
import { createTerminals, type Terminals } from "../agent/terminal.js";
import { newProjectPrompt } from "../core/plan.js";
import { templatePrompt } from "../core/template-prompt.js";
import type { Updater } from "../core/version.js";
import { systemService } from "../daemon/daemon.js";
import { createRun } from "../daemon/run.js";
import { type Service, userEnvironment } from "../daemon/service.js";
import { type Api, createApi } from "../github/api.js";
import type { CopyRepo } from "../github/copy.js";
import type { Package } from "../github/setup.js";
import { packedCommit, storyTemplate } from "../init.js";
import { createLocalDesk, type DeskOptions, type LocalDesk } from "../local/desk.js";
import { createUnattended, type UnattendedOptions } from "../local/unattended.js";
import { EXAMPLE } from "../templates.js";
import { createUpdater, OWN_VERSION, UPDATE_MS } from "../update.js";
import { createApp, type PageFiles } from "./app.js";
import { createAsker } from "./ask.js";
import { ghToken } from "./login.js";
import { createProjects, type ProjectOptions } from "./new-project.js";
import { openInBrowser } from "./open.js";
import { createOwnTemplates, type OwnTemplatesOptions } from "./own-templates.js";
import type { Pulse } from "./pulse.js";
import { configFile, createRepoList, dataFolder } from "./repo-list.js";
import { readSessions, repoOfFolder, sessionsFolder } from "./sessions.js";
import { createTemplateMaker } from "./template-maker.js";

/** Always the same when it is free, so the address looks familiar. */
const PORT = 4680;
const HOST = "127.0.0.1";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export type UiOptions = {
  environment?: NodeJS.ProcessEnv;
  args: string[];
  log: (line: string) => void;
  open?: (url: string) => Promise<boolean>;
  port?: number;
  /** The built page. */
  folder?: string;
  api?: Api;
  own?: Package;
  service?: Service;
  updater?: Updater;
  /** Only for tests, which ask no app. */
  pulse?: (address: string) => Promise<Pulse>;
  terminals?: Terminals;
  connections?: Connections;
  /** Other ways to create projects, for tests. */
  projects?: Partial<ProjectOptions>;
  templates?: Partial<OwnTemplatesOptions>;
  /** The address of the repo of a new template, for tests. */
  templateUrl?: (repo: string) => string;
  /** Another login and way to get the code of a repo, for tests. */
  ask?: { token: () => Promise<string>; copy: CopyRepo };
  /** Other places and programs for the local runs, for tests. */
  local?: Partial<DeskOptions>;
  unattended?: Partial<UnattendedOptions>;
  /** Another way to do a part of them, for tests. */
  desk?: Partial<LocalDesk>;
  /** Where the logs of Claude Code are, and which repo a folder has, for tests. */
  sessions?: Parameters<typeof readSessions>[0];
  /** Where the list of repos is. */
  config?: string;
};

/** `forge ui`: starts the server and opens the page. Gives `undefined` when it could not start. */
export async function startUi(options: UiOptions): Promise<ServerType | undefined> {
  const { args, log, open = openInBrowser, port = PORT } = options;
  try {
    if (args.length > 0) throw new Error(`"forge ui" takes no options, but got "${args[0]}".`);
    const data = dataFolder(process.env);
    const token = randomBytes(32).toString("base64url");
    const page = readPage(options.folder ?? join(import.meta.dirname, "../ui"));
    const repos = createRepoList(options.config ?? configFile(process.env));
    const api = options.api ?? createApi({ token: ghToken });
    const own = options.own ?? { commit: packedCommit(), story: storyTemplate() };
    const templates = createOwnTemplates({
      root: join(data, "templates"),
      token: ghToken,
      ...{ api, repos },
      ...options.templates,
    });
    const terminals =
      options.terminals ??
      createTerminals({
        root: join(data, "plans"),
        environment: process.env,
        newPrompt: (start) => newProjectPrompt(templates.list(), start),
        templatePrompt: () => templatePrompt(templates.list(), EXAMPLE),
      });
    const connections = options.connections ?? createConnections({ environment: process.env });
    const projects = createProjects({
      root: join(data, "projects"),
      token: ghToken,
      ...{ api, own, repos, terminals, templates, log },
      ...options.projects,
    });
    const maker = createTemplateMaker({
      root: join(data, "new-templates"),
      token: ghToken,
      ...{ api, terminals, templates },
      ...(options.templateUrl && { urlOf: options.templateUrl }),
    });
    const asker = createAsker({
      token: ghToken,
      ...{ api, terminals, environment: options.environment ?? process.env },
      ...options.ask,
    });
    const logs = options.sessions ?? { folder: sessionsFolder(process.env), repoOf: repoOfFolder };
    const service = options.service ?? systemService(process.env);
    const run = createRun(userEnvironment(process.env), UPDATE_MS);
    const environment = options.environment ?? process.env;
    const local = createLocalDesk({
      ...{ api, data, environment, repos, service },
      run: createRun(userEnvironment(process.env)),
      ...options.local,
    });
    Object.assign(local, options.desk);
    const unattended = createUnattended({
      ...{ api, version: OWN_VERSION, repos, data: options.local?.data ?? data },
      ...options.unattended,
    });
    const app = createApp({
      updater: options.updater ?? createUpdater({ run, service, data }),
      sessions: (repo, since) => readSessions(logs, repo, since),
      token,
      page,
      port: () => portOf(server),
      repos,
      api,
      own,
      projects,
      maker,
      asker,
      pulse: options.pulse,
      local,
      unattended,
      service,
      terminals,
      connections,
      environment,
      log,
    });
    const server = createAdaptorServer({ fetch: app.fetch });
    await listen(server, port);
    endWith(server, async () => {
      connections.stopAll();
      await terminals.stopAll();
    });

    const url = `http://${HOST}:${portOf(server)}/${token}/`;
    log(`Forge is open at ${url}\nKeep this address to yourself. Press Ctrl+C to stop.`);
    if (!(await open(url))) log("No browser could be started. Open the address yourself.");
    return server;
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** Ctrl+C, a closed terminal or `kill` must not leave an agent behind that nobody sees. */
function endWith(server: ServerType, stopAll: () => Promise<void>) {
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
  const ends = Object.entries(signals).map(([name, code]) => {
    const end = () => void stopAll().finally(() => process.exit(code));
    process.once(name, end);
    return () => process.off(name, end);
  });
  server.once("close", () => {
    for (const forget of ends) forget();
    void stopAll();
  });
}

const portOf = (server: ServerType) => (server.address() as AddressInfo).port;

/** On the port, or on any free one when another program has it. */
async function listen(server: ServerType, port: number): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, HOST, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : "";
    // Windows can reserve a port, which gives EACCES.
    if (port === 0 || (code !== "EADDRINUSE" && code !== "EACCES")) throw error;
    await listen(server, 0);
  }
}

/** All files at once, so no path of a request ever reaches the disk. */
function readPage(folder: string): PageFiles {
  if (!existsSync(join(folder, "index.html"))) {
    throw new Error('The page is not built. Install a release of Forge, or run "pnpm build".');
  }
  const files = readdirSync(folder, { recursive: true, withFileTypes: true });
  return new Map(
    files
      .filter((file) => file.isFile())
      .map((file) => {
        const full = join(file.parentPath, file.name);
        const type = TYPES[extname(file.name)] ?? "application/octet-stream";
        const path = full.slice(folder.length + 1).replaceAll(sep, "/");
        return [path, { type, body: new Uint8Array(readFileSync(full)) }];
      }),
  );
}
