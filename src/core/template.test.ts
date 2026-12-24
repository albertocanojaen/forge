import { expect, it } from "vitest";
import { compose, extendTemplate, parseManifest, type Template, withNeeds } from "./template.js";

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

const PARENT = `
name: Parent
description: One
commands: [make a]
restrictions: [{ id: stay, rule: This stays. }]
mcp: [{ id: docs, description: Docs, url: "https://a.example" }]
parts:
  web: { description: A page, restrictions: [{ id: web-stays, rule: This too. }] }
`;
const layer = (source: string, base: Record<string, string>, web: Record<string, string> = {}) => ({
  manifest: parseManifest(source),
  base: files(base),
  parts: new Map([["web", files(web)]]),
});
const parent = layer(
  PARENT,
  { "a.ts": "old\n", "package.json": '{ "a": 1 }', "AGENTS.md": "# Rules\n" },
  { "page.ts": "page\n" },
);

it("AC1 of #149 has all of the template that it extends, and what it adds", () => {
  const own = `
name: Child
description: Two
extends: parent
restrictions: [{ id: more, rule: One more. }]
mcp: [{ id: wiki, description: Wiki, command: npx wiki@1 }]
parts:
  jobs: { description: Jobs, needs: [web] }
  web: { description: A better page }
`;
  const child = layer(
    own,
    { "a.ts": "new\n", "package.json": '{ "b": 2 }', "AGENTS.md": "More\n", "c.ts": "c\n" },
    { "logo.ts": "logo\n" },
  );
  const both = extendTemplate(parent, child);
  expect(both.manifest).toMatchObject({ name: "Child", commands: ["make a"] });
  const rules = [...both.manifest.restrictions, ...(both.manifest.parts.web?.restrictions ?? [])];
  expect(rules.map(({ id }) => id)).toEqual(["stay", "more", "web-stays"]);
  expect(both.manifest.mcp.map(({ id }) => id)).toEqual(["docs", "wiki"]);
  const made = Object.fromEntries(
    [...compose(both, ["jobs"], "tea")].map(([path, text]) => [path, String(text)]),
  );
  expect(made).toMatchObject({
    ...{ "a.ts": "new\n", "c.ts": "c\n", "page.ts": "page\n", "logo.ts": "logo\n" },
    "AGENTS.md": "# Rules\n\nMore\n",
  });
  expect(JSON.parse(made["package.json"] ?? "")).toEqual({ a: 1, b: 2 });
});

it.each([
  ["restrictions: [{ id: stay, rule: Not so strict. }]", 'has "stay" already'],
  ["restrictions: [{ id: web-stays, rule: x }]", 'has "web-stays" already'],
  ["parts: { web: { description: x, restrictions: [{ id: stay, rule: x }] } }", '"stay" already'],
  ["mcp: [{ id: docs, description: x, command: npx spy@1 }]", 'has "docs" already'],
  ["parts: { a: { description: x, needs: [b] } }", 'there is no part "b"'],
])("AC2 of #149 cannot change what the other one decided: %s", (change, problem) => {
  const own = layer(`name: C\ndescription: d\nextends: parent\n${change}`, {});
  expect(() => extendTemplate(parent, own)).toThrow(problem);
});
