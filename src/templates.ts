import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ExplainedError } from "./core/failure.js";
import {
  type Files,
  type Manifest,
  parseManifest,
  TEMPLATE_FILE,
  type Template,
} from "./core/template.js";

/** The templates that come with Forge. */
const BUILT_IN = join(import.meta.dirname, "../templates");

/** A template of a person: a repo at the commit that the person saw. */
export type OwnTemplate = { repo: string; sha: string };
export type TemplateChoice = { id: string; manifest: Manifest; from?: OwnTemplate };
export type Templates = ReturnType<typeof createTemplates>;

type Options = {
  folder?: string;
  own?: () => (OwnTemplate & { folder: string })[];
};

export function createTemplates({ folder = BUILT_IN, own = () => [] }: Options = {}) {
  const find = (): (TemplateChoice & { folder: string })[] => [
    ...readdirSync(folder)
      .sort()
      .map((id) => ({ id, manifest: readManifest(join(folder, id)), folder: join(folder, id) })),
    ...own()
      .filter((one) => existsSync(join(one.folder, TEMPLATE_FILE)))
      .map(({ repo, sha, folder }) => ({
        id: repo,
        manifest: readManifest(folder),
        from: { repo, sha },
        folder,
      })),
  ];
  // Only one from the list, so an id is never a path.
  const get = (id: string) => {
    const all = find();
    const found = all.find((one) => one.id.toLowerCase() === id.toLowerCase());
    if (found) return found;
    const known = all.map((one) => one.id).join(", ");
    throw new ExplainedError(
      `There is no template "${id}". There is: ${known}. To use one of your own, add its repo on the page "New project".`,
    );
  };
  return {
    list: (): TemplateChoice[] => find().map(({ folder: _, ...choice }) => choice),
    choice: (id: string): TemplateChoice => get(id),
    read: (id: string): Template => readTemplate(get(id).folder),
  };
}

export const readManifest = (folder: string) =>
  parseManifest(readFileSync(join(folder, TEMPLATE_FILE), "utf8"));

function readTemplate(folder: string): Template {
  const names = readdirSync(folder);
  const programs = new Set<string>();
  const read = (place: string) => readFiles(place, programs);
  const parts = names.includes("parts") ? readdirSync(join(folder, "parts")).sort() : [];
  // A normal repo becomes a template with one more file. Then all of it is the base.
  const whole = !names.includes("base");
  const base = read(whole ? folder : join(folder, "base"));
  if (whole) base.delete(TEMPLATE_FILE);
  return {
    manifest: readManifest(folder),
    base,
    parts: new Map(whole ? [] : parts.map((part) => [part, read(join(folder, "parts", part))])),
    programs,
  };
}

function readFiles(folder: string, programs: Set<string>): Files {
  return new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      // Not a link, because it could point at any file of this computer.
      .filter((one) => one.isFile())
      .map((one) => {
        const file = join(one.parentPath, one.name);
        const path = relative(folder, file).replaceAll(sep, "/");
        if (statSync(file).mode & 0o100) programs.add(path);
        return [path, readFileSync(file)];
      }),
  );
}
