import { AGENT_SECRETS } from "../core/agent-run.js";
import type { Runtime } from "../core/config.js";
import { MCP_FILES, variablesIn } from "../core/variables.js";
import { type Api, NoAccessError } from "./api.js";
import { readSecretNames } from "./checks.js";
import { readTexts } from "./repo-files.js";
import { readSettings } from "./setup.js";

/** Never has a value: Forge only looks if there is one. */
export type Key = {
  name: string;
  state: "set" | "missing" | "unknown";
  /** Something works without it. */
  optional?: boolean;
  /** What needs it. */
  use: string;
};
export type Keys = { github: Key[]; computer: Key[] };

/** The keys that a repo needs, on GitHub for the runs and on this computer for its people. */
export async function readKeys(
  api: Api,
  repo: string,
  isSet: (name: string) => boolean,
  /** An agent that a person wants. Without it, the one of `forge.yml`. */
  runtime?: Runtime,
): Promise<Keys> {
  const [{ base, values }, there] = await Promise.all([
    readSettings(api, repo),
    readSecretNames(api, repo).catch((error) => {
      if (error instanceof NoAccessError) return undefined;
      throw error;
    }),
  ]);
  const onGitHub = (name: string): Key["state"] =>
    there === undefined ? "unknown" : there.includes(name) ? "set" : "missing";
  const paths = Object.keys(MCP_FILES) as (keyof typeof MCP_FILES)[];
  const texts = await readTexts(api, repo, base.sha, paths);
  const servers = new Map<string, Set<string>>();
  paths.forEach((path, i) => {
    for (const [name, own] of variablesIn(path, texts[i] ?? "{}")) {
      servers.set(name, new Set([...(servers.get(name) ?? []), ...own]));
    }
  });
  const key = AGENT_SECRETS[runtime ?? values.agent.runtime];
  const others = runtime ? [] : (values.other_agents ?? []);
  const board = "FORGE_PROJECT_TOKEN";
  return {
    github: [
      { name: key, state: onGitHub(key), use: "The agent of each run. It says who pays." },
      ...others.map(({ runtime }) => ({
        name: AGENT_SECRETS[runtime],
        state: onGitHub(AGENT_SECRETS[runtime]),
        optional: true,
        use: `The runs of a story for which you choose the agent "${runtime}".`,
      })),
      {
        name: board,
        state: onGitHub(board),
        optional: true,
        use: "Moves the cards on your project board.",
      },
    ],
    computer: [...servers].map(([name, own]) => ({
      name,
      state: isSet(name) ? "set" : "missing",
      use: `MCP server: ${[...own].join(", ")}`,
    })),
  };
}
