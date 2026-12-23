import { expect, it } from "vitest";
import {
  brokenText,
  type Check,
  type FileChange,
  findBroken,
  restrictionsSchema,
} from "./restrictions.js";

const find = (check: Check, ...changes: FileChange[]) =>
  findBroken([{ id: "one", rule: "A rule.", checks: [check] }], changes).map(
    ({ path, detail }) => `${path}: ${detail}`,
  );
const added = (path: string, after: string): FileChange => ({ path, after });

const apart: Check = {
  kind: "imports",
  in: ["apps/web/**"],
  never: ["@app/db", "apps/api", "@prisma/*"],
};

it.each([
  ['import { db } from "@app/db";', "@app/db"],
  ['import "@app/db/client";', "@app/db/client"],
  ['const { db } = await import("@app/db");', "@app/db"],
  ['const db = require("@app/db")', "@app/db"],
  ['export * from "../../api/src/main.ts";', "../../api/src/main.ts"],
  ['import x from "@prisma/client";', "@prisma/client"],
  ['import {\n  a,\n} from "@app/db";', "@app/db"],
])("AC4 of #143 finds the import in %s", (text, name) => {
  expect(find(apart, added("apps/web/lib/a.ts", text))).toEqual([
    `apps/web/lib/a.ts: it imports "${name}"`,
  ]);
});

it("AC4 of #143 leaves other imports and other files alone", () => {
  const text = 'import "@app/dbx"; import "./api.ts"; import "../db"; import "db";';
  expect(find(apart, added("apps/web/a.ts", text))).toEqual([]);
  expect(find(apart, added("apps/api/a.ts", 'import "@app/db";'))).toEqual([]);
  expect(find(apart, added("apps/web/a.md", 'from "@app/db"'))).toEqual([]);
});

it("lets an exception pass, and only that one", () => {
  const check: Check = { ...apart, never: ["@app/api"], except: ["@app/api/testing"] };
  expect(find(check, added("apps/web/a.ts", 'import "@app/api/testing";'))).toEqual([]);
  expect(find(check, added("apps/web/a.ts", 'import "@app/api/main";'))).toHaveLength(1);
});

it("AC4 of #143 reads the imports of other languages", () => {
  const check: Check = { kind: "imports", in: ["src/**"], never: ["django.db", "java.sql"] };
  expect(find(check, added("src/a.py", "from django.db import models\nimport os"))).toHaveLength(1);
  expect(find(check, added("src/A.java", "import java.sql.Connection;"))).toHaveLength(1);
  expect(find(check, added("src/a.py", "import django"))).toEqual([]);
});

it("AC5 of #143 counts only what the change makes wrong", () => {
  const old = 'import "@app/db";';
  const path = "apps/web/a.ts";
  expect(find(apart, { path, before: old, after: `${old}\nconst a = 1;` })).toEqual([]);
  expect(find(apart, { path, before: old, after: `${old}\nimport "@app/db/x";` })).toHaveLength(1);
  expect(find(apart, { path, before: old })).toEqual([]);
});

it("checks packages, texts, files and frozen files", () => {
  const packages: Check = { kind: "packages", never: ["mongoose"] };
  const json = JSON.stringify({ devDependencies: { mongoose: "1" }, scripts: { mongoose: "x" } });
  expect(find(packages, added("apps/api/package.json", json))).toEqual([
    'apps/api/package.json: it asks for the package "mongoose"',
  ]);
  expect(find(packages, added("package.json", "{"))).toEqual([]);
  expect(
    find({ kind: "text", in: ["src/**"], never: ["any"] }, added("src/a.ts", "x: any")),
  ).toHaveLength(1);

  const files: Check = { kind: "files", never: [".env*", "*.pem"], except: [".env.example"] };
  expect(
    find(files, added("deploy/.env", ""), added("a/.env.example", ""), added("k.pem", "")),
  ).toEqual(["deploy/.env: this file must not exist", "k.pem: this file must not exist"]);

  const frozen: Check = { kind: "frozen", files: ["db/migrations/*/migration.sql"] };
  const path = "db/migrations/1/migration.sql";
  expect(find(frozen, added(path, "a"))).toEqual([]);
  expect(find(frozen, { path, before: "a", after: "b" })).toHaveLength(1);
  expect(find(frozen, { path, before: "a" })).toHaveLength(1);
});

it("finds services with a port that is open to the world", () => {
  const check: Check = { kind: "ports", in: ["deploy/compose.yaml"], only: ["caddy"] };
  const compose = `services:
  caddy: { ports: ["80:80"] }
  postgres: { ports: ["5432:5432"] }
  redis: { ports: ["127.0.0.1:6379:6379", { target: 1, host_ip: 127.0.0.1 }] }
  spy: { network_mode: host }
  api:
`;
  expect(find(check, added("deploy/compose.yaml", compose))).toEqual([
    'deploy/compose.yaml: the service "postgres" opens a port',
    'deploy/compose.yaml: the service "spy" opens a port',
  ]);
});

it("AC1 of #143 refuses a second restriction with the same id", () => {
  const one = { id: "a", rule: "x" };
  expect(restrictionsSchema.safeParse([one, { ...one, rule: "y" }]).success).toBe(false);
});

it("keeps strange names inside code spans", () => {
  const text = brokenText([{ id: "a", rule: "No.", path: "`@ann", detail: 'it imports "@ann"' }]);
  expect(text).toBe('- `"\\u0060@ann"` breaks `a`: it imports `"@ann"`\n\n`a`: No.');
});
