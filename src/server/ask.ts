import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clearAsk, serversIn, writeAsk } from "../agent/ask-folder.js";
import { askPlace } from "../agent/plans.js";
import type { Size, Terminals } from "../agent/terminal.js";
import {
  ASK_AGENTS,
  ASK_PROMPT,
  type AskAgent,
  type AskServers,
  copyOf,
  mergeServers,
} from "../core/ask.js";
import { ConfigError } from "../core/config.js";
import { ExplainedError } from "../core/failure.js";
import { PLAN_FILE } from "../core/plan.js";
import { type Api, TooManyError } from "../github/api.js";
import { readContext } from "../github/context.js";
import { type CopyRepo, copyRepo } from "../github/copy.js";
import { readText } from "../github/repo-files.js";
import { readWorkBase } from "../github/setup.js";
import { readUntrustedFile } from "../report/untrusted-file.js";
import type { Workspace } from "./repo-list.js";

const MAX_PLAN = 1_000_000;

export type AskState = {
  /** Where its terminal is. */
  place: string;
  agents: Record<AskAgent, Omit<AskServers, "content">>;
};
type Options = {
  api: Api;
  token: () => Promise<string>;
  terminals: Terminals;
  /** The variables of this computer. The page gets only the names of those that are missing. */
  environment: NodeJS.ProcessEnv;
  copy?: CopyRepo;
};
export type Asker = ReturnType<typeof createAsker>;

/** Lets an agent of this computer answer about all repos of a workspace. */
export function createAsker({ api, token, terminals, environment, copy = copyRepo }: Options) {
  return {
    /** What the agent would get, without a copy of the code. */
    async look({ name, repos }: Workspace): Promise<AskState> {
      const files = Object.values(ASK_AGENTS);
      const texts = await each(repos, async (repo) => {
        const { sha } = await readWorkBase(api, repo);
        return Promise.all(files.map((file) => readText(api, repo, sha, file)));
      });
      const of = (agent: AskAgent) => {
        const at = files.indexOf(ASK_AGENTS[agent]);
        const sources = repos.map((repo, i) => ({ repo, text: texts[i]?.[at] }));
        const { content: _, servers, ...rest } = mergeServers(agent, sources);
        const isMissing = (name: string) => !environment[name];
        return {
          ...rest,
          servers: servers.map((one) => ({ ...one, needs: one.needs.filter(isMissing) })),
        };
      };
      return {
        place: askPlace(name),
        agents: { claude: of("claude"), opencode: of("opencode") },
      };
    },

    /** `digest` is of the servers that the person saw. With others, nothing starts. */
    async start(workspace: Workspace, agent: AskAgent, digest: string, size: Size): Promise<void> {
      const { name, repos } = workspace;
      if (repos.length === 0) throw new ExplainedError(`${name} has no repo yet. Add one first.`);
      await terminals.launch(askPlace(name), agent, size, async (folder) => {
        const next = join(folder, ".next");
        rmSync(next, { recursive: true, force: true });
        try {
          const secret = await token();
          const found = await each(repos, async (repo) => {
            const [{ branch, sha }, context] = await Promise.all([
              readWorkBase(api, repo),
              readContext(api, repo),
            ]);
            const url = `https://github.com/${repo}.git`;
            await copy({ url, sha, token: secret, folder: join(next, copyOf(repo)) });
            return { repo, branch, sha, context };
          });
          if (serversIn(next, agent, found).digest !== digest) {
            throw new ExplainedError(
              "The MCP servers changed since you saw them. Look at the new list, and start again.",
            );
          }
          clearAsk(folder);
          mkdirSync(folder, { recursive: true });
          renameSync(join(next, "repos"), join(folder, "repos"));
          writeAsk(folder, {
            ...{ agent, name, repos: found },
            context: Object.fromEntries(found.map((one) => [`${one.repo}.md`, one.context])),
            plans: Object.fromEntries(repos.flatMap((repo) => plansOf(terminals, repo))),
          });
        } finally {
          rmSync(next, { recursive: true, force: true });
        }
        return ASK_PROMPT;
      });
    },
  };
}

/** The open plans of a repo that have something in them. */
function plansOf({ plans }: Terminals, repo: string): [string, string][] {
  return plans.list(repo).flatMap(({ id, done, stories }): [string, string][] => {
    if (done || stories === 0) return [];
    const text = readUntrustedFile(plans.folder(repo, id), PLAN_FILE, MAX_PLAN);
    return text ? [[`${repo}/${id}.yaml`, text]] : [];
  });
}

/** All at once. An error says which repo it is about. */
const each = <T>(repos: string[], read: (repo: string) => Promise<T>): Promise<T[]> =>
  settled(
    repos.map((repo) =>
      read(repo).catch((error) => {
        const isKnown = error instanceof ExplainedError || error instanceof ConfigError;
        if (!isKnown || error instanceof TooManyError) throw error;
        throw new ExplainedError(`${repo}: ${error.message}`);
      }),
    ),
  );

/** Waits for the others too, so that no copy goes on after an error. */
async function settled<T>(all: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(all);
  return Promise.all(all);
}
