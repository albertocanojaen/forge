import { z } from "zod";
import { AGENT_SECRETS } from "../core/agent-run.js";
import { ConfigError, parseConfig, type Runtime } from "../core/config.js";
import { BLOCKED_LABEL } from "../core/failure.js";
import { READY_LABEL } from "../core/gate.js";
import { INIT_PATHS } from "../core/init.js";
import { type Api, NoAccessError } from "./api.js";
import { readMoreChecks } from "./more-checks.js";
import { listFolder, readText } from "./repo-files.js";

const FORGE_REPO = "albertocanojaen/forge";

export type Check = {
  /** One word, such as "Secrets". */
  area: "Workflow" | "Secrets" | "Actions" | "Labels" | "Tests" | "Access" | "Harness";
  name: string;
  /** "unknown" when the login may not look at it. "look" is for a person to read, and stops nothing. */
  state: "ok" | "missing" | "unknown" | "look";
  /** What to do when it is not there. */
  help: string;
  /** Something to run in a terminal, or to open. */
  command?: string;
  url?: string;
  /** The screen of the repo where a person can solve it. */
  page?: "config/harness";
  /** Forge can do this itself, after a click. */
  fix?: { id: "labels" | "actions" | "junit"; label: string };
};

// Only the names. GitHub never gives the value of a secret, and Forge never asks for it.
const namesSchema = z.object({ secrets: z.array(z.object({ name: z.string() })) });

/** The names of the secrets that a workflow of the repo can use. */
export async function readSecretNames(api: Api, repo: string, type?: string): Promise<string[]> {
  const at = `repos/${repo}`;
  const read = async (place: string) =>
    (await api.get(`${at}/actions/${place}?per_page=100`, namesSchema)).secrets.map(
      ({ name }) => name,
    );
  const own = await read("secrets");
  const schema = z.object({ owner: z.object({ type: z.string() }) });
  const kind = type ?? (await api.get(at, schema)).owner.type;
  if (kind !== "Organization") return own;
  const shared = await read("organization-secrets").catch((error) => {
    // Those of the repo are known, so what is missing there is still worth a look.
    if (error instanceof NoAccessError && own.length > 0) return [];
    throw error;
  });
  return [...own, ...shared];
}

/** What a repo needs besides its files. Looks only, and changes nothing. */
export async function readChecks(api: Api, repo: string): Promise<Check[]> {
  const at = `repos/${repo}`;
  const settings = `https://github.com/${repo}/settings`;
  const {
    owner,
    default_branch: branch,
    private: hidden,
  } = await api.get(
    at,
    z.object({
      owner: z.object({ type: z.string(), login: z.string().optional() }),
      default_branch: z.string(),
      private: z.boolean().default(false),
    }),
  );
  const state = async (look: () => Promise<boolean>): Promise<Check["state"]> => {
    try {
      return (await look()) ? "ok" : "missing";
    } catch (error) {
      if (error instanceof NoAccessError) return "unknown";
      throw error;
    }
  };
  const workflows = readWorkflows(api, repo, branch);
  const key = AGENT_SECRETS[await agentOf(api, repo, branch)];
  const label = (name: string) => () =>
    api.get(`${at}/labels/${encodeURIComponent(name)}`, z.object({ name: z.string() })).then(
      () => true,
      (error) => {
        if (error instanceof NoAccessError && error.status === 404) return false;
        throw error;
      },
    );

  const looks: [Omit<Check, "state">, () => Promise<boolean>][] = [
    [
      {
        area: "Workflow",
        name: "The workflow of Forge is on the default branch",
        help: "Set up Forge here and merge the pull request.",
      },
      async () => callsForge(await workflows),
    ],
    [
      {
        area: "Secrets",
        name: `The secret ${key}`,
        help: "Use a separate key with a low spending limit, or a token that can only use Copilot. The command asks for it, and only GitHub gets it.",
        command: `gh secret set ${key} --repo ${repo}`,
        url: `${settings}/secrets/actions`,
      },
      async () => (await readSecretNames(api, repo, owner.type)).includes(key),
    ],
    [
      {
        area: "Actions",
        name: "GitHub Actions may open pull requests",
        help: 'Turn on "Allow GitHub Actions to create and approve pull requests".',
        url: `${settings}/actions`,
        fix: { id: "actions", label: "Turn it on" },
      },
      async () =>
        (
          await api.get(
            `${at}/actions/permissions/workflow`,
            z.object({ can_approve_pull_request_reviews: z.boolean() }),
          )
        ).can_approve_pull_request_reviews,
    ],
    [
      {
        area: "Actions",
        name: "GitHub Actions may run Forge",
        help: `Turn on Actions. If only some actions can run, allow those of GitHub and ${FORGE_REPO}/*.`,
        url: `${settings}/actions`,
      },
      () => mayRun(api, at),
    ],
    ...[READY_LABEL, BLOCKED_LABEL].map((name): [Omit<Check, "state">, () => Promise<boolean>] => [
      {
        area: "Labels",
        name: `The label ${name}`,
        help: name === READY_LABEL ? "It starts a run." : "Forge sets it when a run stops.",
        url: `https://github.com/${repo}/labels`,
        fix: { id: "labels", label: "Create the labels" },
      },
      label(name),
    ]),
  ];
  const [own, more] = await Promise.all([
    Promise.all(looks.map(async ([check, look]) => ({ ...check, state: await state(look) }))),
    readMoreChecks(api, { name: repo, owner, hidden }, await workflows),
  ]);
  return [...own, ...more];
}

async function tipOf(api: Api, repo: string, branch: string): Promise<string> {
  const { object } = await api.get(
    `repos/${repo}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
    z.object({ object: z.object({ sha: z.string() }) }),
  );
  return object.sha;
}

/** The agent in `forge.yml`, or the default one when that file cannot be used. */
async function agentOf(api: Api, repo: string, branch: string): Promise<Runtime> {
  try {
    const sha = await tipOf(api, repo, branch);
    return parseConfig(await readText(api, repo, sha, INIT_PATHS.config)).agent.runtime;
  } catch (error) {
    // The tab Agent of the page says what is wrong with the file.
    if (error instanceof NoAccessError || error instanceof ConfigError) return "claude-code";
    throw error;
  }
}

/** Which Forge a workflow uses. */
export type ForgeSource = { repo: string; ref: string };

/** The Forge that this repo calls, or `undefined` when no workflow calls it. */
export async function forgeSource(
  api: Api,
  repo: string,
  branch: string,
): Promise<ForgeSource | undefined> {
  for (const { text } of await readWorkflows(api, repo, branch)) {
    const [found, place = "", ref = ""] = CALL.exec(text) ?? [];
    if (found) return place === "." ? { repo, ref: branch } : { repo: place, ref };
  }
  return undefined;
}

async function readWorkflows(api: Api, repo: string, branch: string) {
  const folder = ".github/workflows";
  const sha = await tipOf(api, repo, branch);
  const files = (await listFolder(api, repo, sha, folder)).filter(
    ({ path, mode }) => /\.ya?ml$/.test(path) && mode.startsWith("100"),
  );
  return Promise.all(
    files.map(async ({ path: name }) => {
      const path = `${folder}/${name}`;
      return { path, text: (await readText(api, repo, sha, path)) ?? "" };
    }),
  );
}

/** The repo of Forge calls the file in its own folder. */
const callsForge = (workflows: { text: string }[]) => workflows.some(({ text }) => CALL.test(text));
const CALL =
  /^\s*uses:\s*["']?(\.|[\w.-]+\/[\w.-]+)\/\.github\/workflows\/forge\.yml(?:@([\w./-]+))?/m;

async function mayRun(api: Api, at: string): Promise<boolean> {
  const { enabled, allowed_actions: allowed } = await api.get(
    `${at}/actions/permissions`,
    z.object({ enabled: z.boolean(), allowed_actions: z.string().optional() }),
  );
  if (!enabled || allowed === "local_only") return false;
  if (allowed !== "selected") return true;
  const { github_owned_allowed: github, patterns_allowed: patterns } = await api.get(
    `${at}/actions/permissions/selected-actions`,
    z.object({ github_owned_allowed: z.boolean(), patterns_allowed: z.array(z.string()) }),
  );
  const names = [`${FORGE_REPO}/*`, `${FORGE_REPO.split("/")[0]}/*`];
  return (
    github &&
    patterns.some((pattern) => names.includes(pattern) || pattern.startsWith(`${FORGE_REPO}/`))
  );
}
