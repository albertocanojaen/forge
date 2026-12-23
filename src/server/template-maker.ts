import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { TEMPLATE, type Terminals } from "../agent/terminal.js";
import { ExplainedError } from "../core/failure.js";
import type { McpServer } from "../core/mcp.js";
import { brokenText, findBroken, type Restriction } from "../core/restrictions.js";
import { compose, restrictionsOf, TEMPLATE_FILE, type Template } from "../core/template.js";
import type { Api } from "../github/api.js";
import {
  createRepo,
  firstCommit,
  firstPush,
  readOwners,
  readPerson,
  repoId,
} from "../github/new-repo.js";
import type { OwnTemplates } from "./own-templates.js";

const MAX_FILES = 2_000;
const MAX_BYTES = 20_000_000;
/** What a template can have. The rest of the folder belongs to the conversation. */
const WANTED = [TEMPLATE_FILE, "README.md", "base", "parts"];
const SKIPPED = [".git", "node_modules"];
const SECRETS = /(^|\/)(\.env(\.(?!example$)[^/]*)?|id_(rsa|ed25519)|[^/]*\.(pem|key|p12))$/;

export type TemplateReview = {
  /** Of exactly these files. Only they can go into a repo. */
  id: string;
  name: string;
  description: string;
  parent?: string | undefined;
  commands: string[];
  restrictions: (Restriction & { part?: string })[];
  parts: { id: string; description: string }[];
  mcp: McpServer[];
  files: string[];
  owners: string[];
};
export type NewTemplate = {
  id: string;
  plan: number;
  owner: string;
  name: string;
  private: boolean;
};

type Options = {
  /** Has a folder for each version that a person looked at. */
  root: string;
  api: Api;
  token: () => Promise<string>;
  terminals: Terminals;
  templates: OwnTemplates;
  urlOf?: (repo: string) => string;
};

/** Takes the files that an agent wrote, and makes a template of them. Runs nothing of them. */
export function createTemplateMaker({ root, api, token, terminals, templates, ...rest }: Options) {
  const { urlOf = (repo) => `https://github.com/${repo}.git` } = rest;
  /** The repos that this program made and could not finish. */
  const started = new Map<string, number>();

  return {
    async review(plan: number): Promise<TemplateReview> {
      const from = terminals.plans.folder(TEMPLATE, plan);
      if (!existsSync(join(from, TEMPLATE_FILE))) {
        throw new ExplainedError(`There is no ${TEMPLATE_FILE} yet. Ask your agent to write it.`);
      }
      const { id, files } = keep(from, root);
      const template = templates.readAt(join(root, id));
      check(template);
      const { manifest } = template;
      const parts = Object.entries(manifest.parts);
      return {
        id,
        name: manifest.name,
        description: manifest.description,
        parent: manifest.extends,
        commands: manifest.commands,
        restrictions: [
          ...manifest.restrictions,
          ...parts.flatMap(([part, { restrictions }]) =>
            restrictions.map((one) => ({ ...one, part })),
          ),
        ],
        parts: parts.map(([id, { description }]) => ({ id, description })),
        mcp: [...manifest.mcp, ...parts.flatMap(([, { mcp }]) => mcp)],
        files,
        owners: await readOwners(api),
      };
    },

    /** Puts the files that the person saw in a new repo, and the template in the list. */
    async create({ id, plan, owner, name, private: hidden }: NewTemplate): Promise<string> {
      const seen = join(root, id);
      if (!existsSync(seen)) throw new ExplainedError("Check the template again first.");
      if (!(await readOwners(api)).includes(owner)) {
        throw new ExplainedError(`Your login has no account or organization ${owner}.`);
      }
      const repo = `${owner}/${name}`;
      const there = await repoId(api, repo);
      if (there !== undefined && there !== started.get(repo)) {
        throw new ExplainedError(
          `${repo} exists already, so nothing was changed. Choose another name.`,
        );
      }
      const work = mkdtempSync(`${seen}.`);
      try {
        copy(seen, work, listAll(seen));
        const person = await readPerson(api);
        const commit = await firstCommit(work, person);
        if (there === undefined) started.set(repo, await createRepo(api, { repo, hidden, person }));
        await firstPush(work, {
          ...{ commit, url: urlOf(repo), token: await token() },
          branches: ["main"],
        });
        await templates.add(repo);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
      started.delete(repo);
      terminals.plans.change(TEMPLATE, plan, { done: true });
      return repo;
    },
  };
}
export type TemplateMaker = ReturnType<typeof createTemplateMaker>;

/** Tries it with no part, with each one and with all, as different projects would have it. */
function check(template: Template) {
  const all = Object.keys(template.manifest.parts);
  for (const parts of [[], ...all.map((part) => [part]), all]) {
    const files = compose(template, parts, "try-it");
    const broken = findBroken(
      restrictionsOf(template.manifest, parts),
      [...files].map(([path, content]) => ({ path, after: content.toString("utf8") })),
    );
    if (broken.length === 0) continue;
    const made = parts.length > 0 ? `With ${parts.join(", ")}, the` : "The";
    throw new ExplainedError(
      `${made} files of the template break its own restrictions. Ask your agent to correct one of them.\n\n${brokenText(broken)}`,
    );
  }
}

/** Copies the files, so that the agent cannot change what the person saw. */
function keep(from: string, root: string): { id: string; files: string[] } {
  const files = listAll(from);
  const secret = files.find((path) => SECRETS.test(path));
  if (secret) {
    throw new ExplainedError(
      `${secret} looks like a secret, and a template never has one. Remove it, and check again.`,
    );
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const part = mkdtempSync(join(root, "new."));
  try {
    copy(from, part, files);
    const hash = createHash("sha256");
    for (const path of files) {
      const content = readFileSync(join(part, path));
      hash.update(JSON.stringify([path, isProgram(join(part, path)), content.length]));
      hash.update(content);
    }
    const id = hash.digest("hex");
    if (!existsSync(join(root, id))) renameSync(part, join(root, id));
    return { id, files };
  } finally {
    rmSync(part, { recursive: true, force: true });
  }
}

const isProgram = (file: string) => (lstatSync(file).mode & 0o100) !== 0;

/** Never a link, because it could point at any file of this computer. */
function listAll(folder: string): string[] {
  const files: string[] = [];
  let bytes = 0;
  const add = (place: string) => {
    const { mode, size } = lstatSync(place);
    const isFolder = (mode & 0o170000) === 0o040000;
    if (isFolder) {
      for (const name of readdirSync(place)) if (!SKIPPED.includes(name)) add(join(place, name));
      return;
    }
    if ((mode & 0o170000) !== 0o100000) return;
    files.push(relative(folder, place).replaceAll(sep, "/"));
    bytes += size;
    if (files.length > MAX_FILES || bytes > MAX_BYTES) {
      throw new ExplainedError(
        `The template has more than ${MAX_FILES} files or ${MAX_BYTES / 1_000_000} MB. Remove what a project does not need, such as results of a build.`,
      );
    }
  };
  for (const name of WANTED) if (existsSync(join(folder, name))) add(join(folder, name));
  return files.sort();
}

function copy(from: string, to: string, files: string[]) {
  for (const path of files) {
    const file = join(to, path);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(join(from, path), file);
    chmodSync(file, isProgram(join(from, path)) ? 0o755 : 0o644);
  }
}
