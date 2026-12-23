import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ExplainedError } from "./core/failure.js";
import {
  extendManifest,
  extendTemplate,
  type Files,
  type Manifest,
  parseManifest,
  TEMPLATE_FILE,
  type Template,
} from "./core/template.js";

/** The templates that come with Forge. */
const BUILT_IN = join(import.meta.dirname, "../templates");
/** One with parts, to learn from. */
export const EXAMPLE = join(BUILT_IN, "product");

/** A template of a person: a repo at the commit that the person saw. */
export type OwnTemplate = { repo: string; sha: string };
export type TemplateChoice = { id: string; manifest: Manifest; from?: OwnTemplate };
export type Templates = ReturnType<typeof createTemplates>;

type Options = {
  folder?: string;
  own?: () => (OwnTemplate & { folder: string })[];
};

export function createTemplates({ folder = BUILT_IN, own = () => [] }: Options = {}) {
  type Place = { id: string; folder: string; from?: OwnTemplate };
  const places = (): Place[] => [
    ...readdirSync(folder)
      .sort()
      .map((id) => ({ id, folder: join(folder, id) })),
    ...own()
      .filter((one) => existsSync(join(one.folder, TEMPLATE_FILE)))
      .map(({ repo, sha, folder }) => ({ id: repo, folder, from: { repo, sha } })),
  ];
  // Only one from the list, so an id is never a path.
  const get = (id: string): Place => {
    const all = places();
    const found = all.find((one) => isSame(one.id, id));
    if (found) return found;
    const known = all.map((one) => one.id).join(", ");
    throw new ExplainedError(
      `There is no template "${id}". There is: ${known}. To use one of your own, add its repo on the page "New project".`,
    );
  };
  /** One after the other, from the one in `folder` to the one that extends nothing. */
  function chain(folder: string, id?: string): { folder: string; manifest: Manifest }[] {
    const all = [{ folder, manifest: readManifest(folder) }];
    for (let next = all[0]?.manifest.extends; next; ) {
      const place = get(next);
      const isOwn = isSame(place.id, id ?? "") || all.some((one) => one.folder === place.folder);
      if (all.length > MAX_DEPTH || isOwn) {
        throw new ExplainedError(
          `The template "${all[0]?.manifest.name}" extends itself, or more than ${MAX_DEPTH} others in a row. Correct "extends".`,
        );
      }
      const manifest = readManifest(place.folder);
      all.push({ folder: place.folder, manifest });
      next = manifest.extends;
    }
    return all;
  }
  const manifestAt = (folder: string) =>
    chain(folder)
      .map(({ manifest }) => manifest)
      .reduceRight((parent, own) => extendManifest(parent, own));
  const choiceAt = ({ id, folder, from }: Place): TemplateChoice => ({
    id,
    manifest: manifestAt(folder),
    ...(from && { from }),
  });
  /** An own one can stop working, when the one that it extends changes. The others go on. */
  const tried = (): (TemplateChoice | { id: string; from?: OwnTemplate; problem: string })[] =>
    places().map((place) => {
      try {
        return choiceAt(place);
      } catch (error) {
        if (!(error instanceof ExplainedError) || !place.from) throw error;
        return { id: place.id, from: place.from, problem: error.message };
      }
    });
  return {
    list: (): TemplateChoice[] => tried().flatMap((one) => ("problem" in one ? [] : [one])),
    broken: () => tried().flatMap((one) => ("problem" in one ? [one] : [])),
    choice: (id: string): TemplateChoice => choiceAt(get(id)),
    read: (id: string): Template => readAt(get(id).folder),
    readAt,
    /** The own templates that need this one. */
    usersOf: (id: string): string[] =>
      places()
        .filter(({ folder, from }) => from && isSame(readManifest(folder).extends ?? "", id))
        .map((one) => one.id),
  };

  /** A template that is not in the list yet. `id` is what it will have there. */
  function readAt(folder: string, id?: string): Template {
    return chain(folder, id)
      .map((one) => readTemplate(one.folder))
      .reduceRight((parent, own) => extendTemplate(parent, own));
  }
}
const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const MAX_DEPTH = 5;

const readManifest = (folder: string) =>
  parseManifest(readFileSync(join(folder, TEMPLATE_FILE), "utf8"));

function readTemplate(folder: string): Template {
  const names = readdirSync(folder);
  const programs = new Set<string>();
  const read = (place: string) => readFiles(place, programs);
  const parts = names.includes("parts") ? readdirSync(join(folder, "parts")).sort() : [];
  // A normal repo becomes a template with one more file. Then all of it is the base. One that extends
  // another needs no files at all.
  const manifest = readManifest(folder);
  const hasBase = names.includes("base");
  const whole = !hasBase && !manifest.extends;
  const base: Files = whole ? read(folder) : hasBase ? read(join(folder, "base")) : new Map();
  if (whole) base.delete(TEMPLATE_FILE);
  return {
    manifest,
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
