import { parse, stringify } from "yaml";
import { z } from "zod";
import { ExplainedError } from "./failure.js";
import { chooseMcp, type McpServer, mcpListSchema } from "./mcp.js";
import { type Restriction, restrictionsSchema } from "./restrictions.js";

export const TEMPLATE_FILE = "forge-template.yml";

const id = z.string().regex(/^[a-z][a-z0-9-]*$/, 'use small letters, digits and "-"');
const line = z.string().trim().min(1).max(300);
// Without a shell, so a word cannot start something else.
const command = line.regex(
  /^[\w@./:=+-]+( [\w@./:=+-]+)*$/,
  "use only plain words, without quotes",
);

const manifestSchema = z.strictObject({
  name: line,
  description: line,
  /** Run in the new project, in this order. The last ones should check that all of it works. */
  commands: z.array(command).min(1).max(10),
  /** What always holds in a project of this template. A plan can add some, and remove none. */
  restrictions: restrictionsSchema.default([]),
  /** What a plan can choose for the agents of people. */
  mcp: mcpListSchema,
  parts: z
    .record(
      id,
      z.strictObject({
        description: line,
        needs: z.array(id).default([]),
        restrictions: restrictionsSchema.default([]),
        mcp: mcpListSchema,
        /** Text for a line "forge:<at>" in a file of the base, such as an import. */
        insert: z
          .array(z.strictObject({ file: line, at: id, text: z.string().min(1) }))
          .default([]),
      }),
    )
    .default({}),
});
export type Manifest = z.infer<typeof manifestSchema>;

/** The files of a folder, by their path. */
export type Files = Map<string, Buffer>;
export type Template = {
  manifest: Manifest;
  base: Files;
  /** By the name of the folder: one part, or several with "+" when they are chosen together. */
  parts: Map<string, Files>;
  /** The files that are programs. */
  programs?: Set<string>;
};

export function parseManifest(source: string): Manifest {
  let file: unknown;
  try {
    file = parse(source);
  } catch (error) {
    throw wrong([error instanceof Error ? error.message : String(error)]);
  }
  const result = manifestSchema.safeParse(file);
  if (!result.success) {
    throw wrong(
      result.error.issues.map(
        ({ path, message }) => `${path.join(".") || "whole file"}: ${message}`,
      ),
    );
  }
  const names = Object.keys(result.data.parts);
  const problems = Object.entries(result.data.parts).flatMap(([part, { needs }]) =>
    needs
      .filter((need) => !names.includes(need))
      .map((need) => `parts.${part}.needs: there is no part "${need}"`),
  );
  if (problems.length > 0) throw wrong(problems);
  return result.data;
}
const wrong = (problems: string[]) =>
  new ExplainedError(
    `${TEMPLATE_FILE} is not valid. Fix this and try again:\n${problems.join("\n")}`,
  );

/** The chosen parts and all that they need, in the order of the template. */
export function withNeeds({ name, parts }: Manifest, chosen: string[]): string[] {
  const all = new Set<string>();
  const add = (part: string) => {
    if (all.has(part)) return;
    const found = Object.hasOwn(parts, part) ? parts[part] : undefined;
    if (!found) {
      const known = Object.keys(parts).join(", ") || "none";
      throw new ExplainedError(`The template "${name}" has no part "${part}". It has: ${known}.`);
    }
    all.add(part);
    found.needs.forEach(add);
  };
  chosen.forEach(add);
  return Object.keys(parts).filter((part) => all.has(part));
}

/** Those of the template and of its chosen parts, and then those that the plan adds. */
export function restrictionsOf(
  manifest: Manifest,
  chosen: string[],
  added: Restriction[] = [],
): Restriction[] {
  const parts = withNeeds(manifest, chosen).flatMap(
    (part) => manifest.parts[part]?.restrictions ?? [],
  );
  const own = [...manifest.restrictions, ...parts];
  for (const { id } of added) {
    if (!own.some((one) => one.id === id)) continue;
    throw new ExplainedError(
      `restrictions: "${id}" is a restriction of the template "${manifest.name}", and a plan cannot change it. Give yours another id.`,
    );
  }
  return [...own, ...added];
}

/** The MCP servers that a plan chose from those of the template and of its chosen parts. */
export function mcpOf(manifest: Manifest, parts: string[], chosen: string[]): McpServer[] {
  const own = withNeeds(manifest, parts).flatMap((part) => manifest.parts[part]?.mcp ?? []);
  return chooseMcp([...manifest.mcp, ...own], chosen, manifest.name);
}

/** All files of a project. `name` goes in the place of `__NAME__`. */
export function compose(
  { manifest, base, parts }: Template,
  chosen: string[],
  name: string,
): Files {
  const all = withNeeds(manifest, chosen);
  const files: Files = new Map();
  const layers = [base];
  for (const [folder, layer] of parts) {
    if (folder.split("+").every((part) => all.includes(part))) layers.push(layer);
  }
  for (const layer of layers) {
    for (const [stored, content] of layer) {
      // npm leaves a real .gitignore out of a package.
      const path = stored.replace(/(^|\/)_gitignore$/, "$1.gitignore");
      const old = files.get(path);
      files.set(path, old ? join(path, old, content) : content);
    }
  }
  for (const part of all) {
    for (const { file, at, text } of manifest.parts[part]?.insert ?? []) {
      const old = files.get(file)?.toString("utf8");
      const mark = new RegExp(`^[^\\n]*\\bforge:${at}\\b[^\\n]*$`, "m");
      if (old === undefined || !mark.test(old)) {
        throw new ExplainedError(`The part "${part}" needs a line "forge:${at}" in ${file}.`);
      }
      // The line stays for the next part.
      files.set(file, Buffer.from(old.replace(mark, (line) => `${text.trimEnd()}\n${line}`)));
    }
  }
  return new Map(
    [...files].map(([path, content]) => {
      if (content.includes(0)) return [path, content];
      const text = content
        .toString("utf8")
        .replace(/^[^\n]*\bforge:[a-z][a-z0-9-]*\b[^\n]*\n/gm, "")
        .replaceAll("__NAME__", name);
      return [path, Buffer.from(text)];
    }),
  );
}

/** Two layers have the same file. */
function join(path: string, old: Buffer, added: Buffer): Buffer {
  const [a, b] = [old.toString("utf8"), added.toString("utf8")];
  if (path.endsWith(".json")) {
    return Buffer.from(`${JSON.stringify(merge(JSON.parse(a), JSON.parse(b)), null, 2)}\n`);
  }
  if (/\.ya?ml$/.test(path)) {
    // The comment at the top says what the file is for. Those inside are lost.
    const top = /^(#.*\n)*/.exec(a)?.[0] ?? "";
    return Buffer.from(top + stringify(merge(parse(a), parse(b)), { lineWidth: 0 }));
  }
  if (/(^|\/)\.gitignore$|\.example$|\.md$|Caddyfile$/.test(path)) {
    return Buffer.from(`${a.trimEnd()}\n${path.endsWith(".md") ? "\n" : ""}${b}`);
  }
  throw new ExplainedError(
    `Two parts of the template have the file ${path}. Give one another name.`,
  );
}

function merge(a: unknown, b: unknown): unknown {
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b.filter((one) => !a.includes(one))];
  if (!isRecord(a) || !isRecord(b)) return b;
  const both = { ...a };
  for (const [key, value] of Object.entries(b)) {
    both[key] = Object.hasOwn(a, key) ? merge(a[key], value) : value;
  }
  return both;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
