import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  ASK_AGENTS,
  type AskAgent,
  type AskRepo,
  askClaude,
  askRules,
  copyOf,
  instructionsOf,
  mergeServers,
} from "../core/ask.js";

const KINDS = ["skills", "agents", "commands"];
const PLACES = [".claude", ".opencode"];
/** All that Forge makes. What the agent keeps for itself, such as its permissions, stays. */
const MADE = [
  ...["repos", "context", "plans", "AGENTS.md", "CLAUDE.md", ...Object.values(ASK_AGENTS)],
  ...PLACES.flatMap((place) => KINDS.map((kind) => `${place}/${kind}`)),
];

export type AskInput = {
  agent: AskAgent;
  name: string;
  repos: Pick<AskRepo, "repo" | "branch" | "sha">[];
  /** Texts for the agent, by path in `context/` and `plans/`. Untrusted. */
  context: Record<string, string>;
  plans: Record<string, string>;
};

/** Takes away what an earlier start made. */
export function clearAsk(folder: string) {
  for (const path of MADE) rmSync(join(folder, path), { recursive: true, force: true });
}

/**
 * Makes one folder of the copies in `repos/`, so that the agent finds the settings of each. Claude
 * Code finds the rules in the folder of a repo by itself, when it reads a file there.
 */
export function writeAsk(folder: string, { agent, name, repos, context, plans }: AskInput) {
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const file = agent === "claude" ? ["CLAUDE.md", "AGENTS.md"] : ["AGENTS.md", "CLAUDE.md"];
  const all = repos.map((one): AskRepo => {
    const root = join(folder, copyOf(one.repo));
    const hidden: string[] = [];
    for (const kind of PLACES.flatMap((place) => KINDS.map((kind) => `${place}/${kind}`))) {
      for (const entry of namesIn(join(root, kind))) {
        const [from, to] = [join(root, kind, entry), join(folder, kind, entry)];
        if (!existsSync(to)) cpSync(from, to, { recursive: true });
        else if (!isSame(from, to)) hidden.push(`${kind}/${entry}`);
      }
    }
    const instructions = file.filter((path) => existsSync(join(root, path))).slice(0, 1);
    return { ...one, instructions, hidden };
  });
  const { content } = serversIn(folder, agent, repos);
  const settings = JSON.parse(content);
  if (agent === "opencode") {
    settings.instructions = [...all.flatMap(instructionsOf), ...settings.instructions];
  }
  write(ASK_AGENTS[agent], `${JSON.stringify(settings, null, 2)}\n`);
  write("AGENTS.md", askRules(name, all, Object.keys(plans)));
  if (agent === "claude") write("CLAUDE.md", askClaude(all));
  for (const [path, text] of Object.entries(context)) write(`context/${path}`, text);
  for (const [path, text] of Object.entries(plans)) write(`plans/${path}`, text);
}

/** The servers in the copies, which are what really starts. */
export const serversIn = (folder: string, agent: AskAgent, repos: { repo: string }[]) =>
  mergeServers(
    agent,
    repos.map(({ repo }) => {
      const file = join(folder, copyOf(repo), ASK_AGENTS[agent]);
      return { repo, text: existsSync(file) ? readFileSync(file, "utf8") : undefined };
    }),
  );

const namesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder) : []);
/** A copy has no links, so this stays inside. */
const filesIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((one) => one.isFile())
        .map((one) => join(one.parentPath, one.name).slice(folder.length + 1))
    : [];

function isSame(a: string, b: string): boolean {
  const list = (root: string) => {
    const files = filesIn(root);
    return files.length > 0 ? files.sort() : [""];
  };
  const [one, other] = [list(a), list(b)];
  return (
    basename(a) === basename(b) &&
    one.join("\0") === other.join("\0") &&
    one.every((path) => read(join(a, path))?.equals(read(join(b, path)) ?? Buffer.alloc(0)))
  );
}
const read = (path: string): Buffer | undefined => {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
};
