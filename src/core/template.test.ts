import { expect, it } from "vitest";
import { compose, parseManifest, type Template, withNeeds } from "./template.js";

const files = (all: Record<string, string>) =>
  new Map(Object.entries(all).map(([path, text]) => [path, Buffer.from(text)]));
const manifest = parseManifest(`
name: Shop
description: A shop
commands: [pnpm install]
parts:
  web: { description: A page }
  jobs:
    description: Work for later
    needs: [web]
    insert: [{ file: app.ts, at: imports, text: import "./jobs.ts"; }]
  mail: { description: Sends mail }
`);
const template: Template = {
  manifest,
  base: files({
    "package.json": '{ "name": "__NAME__", "scripts": { "a": "1" }, "files": ["x"] }',
    "app.ts": "// forge:imports\nstart();\n",
    _gitignore: "dist\n",
    "ci.yml": "# Checks\nservices:\n  db: {}\n",
  }),
  parts: new Map([
    [
      "web",
      files({
        "web/page.ts": "page",
        "package.json": '{ "scripts": { "b": "2" }, "files": ["x", "y"] }',
      }),
    ],
    [
      "jobs",
      files({ "jobs.ts": "jobs", "ci.yml": "services:\n  jobs: {}\n", _gitignore: "tmp\n" }),
    ],
    ["mail", files({ "mail.ts": "mail" })],
    ["jobs+mail", files({ "both.ts": "both" })],
  ]),
};
const make = (...parts: string[]) =>
  Object.fromEntries(
    [...compose(template, parts, "tea")].map(([path, text]) => [path, String(text)]),
  );

it("AC3 of #123 reads the parts of a template and what they need", () => {
  expect(withNeeds(manifest, ["jobs"])).toEqual(["web", "jobs"]);
  expect(() => withNeeds(manifest, ["x"])).toThrow('no part "x". It has: web, jobs, mail.');
  expect(() => withNeeds(manifest, ["constructor"])).toThrow("no part");
});

it.each([
  ["name: A", "description: "],
  ["name: A\ndescription: b\ncommands: ['a; b']", "commands.0: use only plain words"],
  [
    "name: A\ndescription: b\ncommands: [a]\nparts: { p: { description: c, needs: [q] } }",
    'parts.p.needs: there is no part "q"',
  ],
  ["name: [", "forge-template.yml is not valid"],
])("AC3 of #123 names the mistake in %j", (source, message) => {
  expect(() => parseManifest(source)).toThrow(message);
});

it("AC4 of #123 has the files of the template and only the chosen parts", () => {
  const alone = make();
  expect(Object.keys(alone).sort()).toEqual([".gitignore", "app.ts", "ci.yml", "package.json"]);
  expect(alone["app.ts"]).toBe("start();\n");
  expect(JSON.parse(alone["package.json"] ?? "")).toMatchObject({ name: "tea" });
  const all = make("jobs", "mail");
  expect(all).toMatchObject({
    "both.ts": "both",
    "web/page.ts": "page",
    ".gitignore": "dist\ntmp\n",
  });
  expect(all["app.ts"]).toBe('import "./jobs.ts";\nstart();\n');
  expect(all["ci.yml"]).toBe("# Checks\nservices:\n  db: {}\n  jobs: {}\n");
  expect(JSON.parse(all["package.json"] ?? "")).toEqual({
    name: "tea",
    scripts: { a: "1", b: "2" },
    files: ["x", "y"],
  });
  expect(make("jobs")).not.toHaveProperty("both.ts");
});

it("AC4 of #123 refuses two parts with the same code file", () => {
  const parts = new Map([["web", files({ "app.ts": "other" })]]);
  expect(() => compose({ ...template, parts }, ["web"], "tea")).toThrow("have the file app.ts");
});
