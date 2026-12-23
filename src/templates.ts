import { readdirSync, readFileSync } from "node:fs";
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
const OWN = join(import.meta.dirname, "../templates");

export type TemplateChoice = { id: string; manifest: Manifest };
export type Templates = ReturnType<typeof createTemplates>;

export function createTemplates(folder = OWN) {
  const list = (): TemplateChoice[] =>
    readdirSync(folder, { withFileTypes: true })
      .filter((one) => one.isDirectory())
      .map(({ name }) => ({ id: name, manifest: readManifest(join(folder, name)) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  return {
    list,
    read(id: string): Template {
      const known = list().map((one) => one.id);
      // Only names from the list, so an id is never a path.
      if (!known.includes(id)) {
        throw new ExplainedError(`There is no template "${id}". There is: ${known.join(", ")}.`);
      }
      return readTemplate(join(folder, id));
    },
  };
}

const readManifest = (folder: string) =>
  parseManifest(readFileSync(join(folder, TEMPLATE_FILE), "utf8"));

function readTemplate(folder: string): Template {
  const parts = readdirSync(folder).includes("parts")
    ? readdirSync(join(folder, "parts")).sort()
    : [];
  return {
    manifest: readManifest(folder),
    base: readFiles(join(folder, "base")),
    parts: new Map(parts.map((part) => [part, readFiles(join(folder, "parts", part))])),
  };
}

function readFiles(folder: string): Files {
  return new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      // Not a link, because it could point at any file of this computer.
      .filter((one) => one.isFile())
      .map((one) => {
        const file = join(one.parentPath, one.name);
        return [relative(folder, file).replaceAll(sep, "/"), readFileSync(file)];
      }),
  );
}
