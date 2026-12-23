import { expect, it } from "vitest";
import { findBroken } from "./core/restrictions.js";
import { compose, restrictionsOf } from "./core/template.js";
import { createTemplates } from "./templates.js";

const templates = createTemplates();
it.each(templates.list().map(({ id }) => id))("%s keeps its own restrictions", (id) => {
  const template = templates.read(id);
  const parts = Object.keys(template.manifest.parts);
  const files = [...compose(template, parts, "shop")];
  const changes = files.map(([path, text]) => ({ path, after: text.toString("utf8") }));
  expect(findBroken(restrictionsOf(template.manifest, parts), changes)).toEqual([]);
});
