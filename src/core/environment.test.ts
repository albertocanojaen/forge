import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { type EnvironmentInput, fingerprintOf, resolveEnvironment } from "./environment.js";

const worker = { image: `sha256:${"a".repeat(64)}`, node: "24.24.0", npm: "11.21.3" };
/** A project with these files, and with these settings in `app`. */
function resolve(
  files: Record<string, string>,
  app: object = { install: "npm ci", test: "npm test" },
  change: Partial<EnvironmentInput> = {},
) {
  return resolveEnvironment({
    app: parseConfig(JSON.stringify({ app })).app,
    rootFiles: Object.keys(files),
    read: (path) => files[path],
    ...{ worker, ...change },
  });
}
const npm = { "package.json": "{}", "package-lock.json": "{}" };

describe("AC1 of #235", () => {
  it("AC1 of #235 has the versions, the image, the lock file and the commands", () => {
    const found = resolve(
      { "package.json": '{"packageManager":"pnpm@10.1.2+sha512.ab"}', "pnpm-lock.yaml": "x" },
      { install: "pnpm install --frozen-lockfile", test: "pnpm test", checks: ["pnpm lint"] },
    );
    expect(found).toEqual({
      ...{ version: 1, image: worker.image, node: "24.24.0" },
      manager: { name: "pnpm", version: "10.1.2" },
      lockfile: {
        path: "pnpm-lock.yaml",
        sha256: "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881",
      },
      ...{ install: "pnpm install --frozen-lockfile", test: "pnpm test", checks: ["pnpm lint"] },
    });
  });

  it("AC1 of #235 every part changes the fingerprint, and nothing else does", () => {
    const base = resolve(npm);
    expect(fingerprintOf(base)).toBe(fingerprintOf(resolve({ ...npm, "README.md": "new" })));
    const others = [
      resolve({ ...npm, "package-lock.json": '{"a":1}' }),
      resolve(npm, { install: "npm ci", test: "npm test -- --bail" }),
      resolve(npm, { install: "npm ci --ignore-scripts", test: "npm test" }),
      resolve(npm, { install: "npm ci", test: "npm test", checks: ["npm run build"] }),
      ...[{ image: `sha256:${"b".repeat(64)}` }, { node: "24.25.0" }, { npm: "11.22.0" }].map(
        (one) => resolve(npm, undefined, { worker: { ...worker, ...one } }),
      ),
    ].map(fingerprintOf);
    expect(new Set([fingerprintOf(base), ...others]).size).toBe(others.length + 1);
  });
});

describe("AC3 of #235", () => {
  const pnpm = (text: string) => ({ "package.json": text, "pnpm-lock.yaml": "" });
  it.each([
    ["two lock files", { ...npm, "yarn.lock": "" }, {}, /lock files of npm and yarn\. Delete/],
    ["no lock file", { "package.json": "{}" }, {}, /no lock file of npm\. Commit package-lock/],
    [
      "a lock file of another manager",
      { "package.json": '{"packageManager":"yarn@4.1.0"}', "package-lock.json": "" },
      { install: "yarn install" },
      /says yarn, and the only lock file is of another one: package-lock.json/,
    ],
    [
      "an install command of another manager",
      { "package.json": '{"packageManager":"pnpm@10.1.2"}', "pnpm-lock.yaml": "" },
      { install: "npm ci" },
      /uses npm, and the project uses pnpm/,
    ],
    ["no version", pnpm("{}"), { install: "pnpm install" }, /which version of pnpm/],
    ["an unknown manager", pnpm('{"packageManager":"vlt@1.0.0"}'), {}, /Forge knows npm/],
    ["another Node", { ...npm, "package.json": '{"engines":{"node":"^22"}}' }, {}, /engines.node/],
    ["no package.json", { "go.mod": "" }, {}, /knows only Node/],
    ["a package.json that is no JSON", { "package.json": "{" }, {}, /is not valid/],
    ["Docker", npm, { test: "A=1 docker compose up && npm test" }, /needs docker/],
    [
      "Docker in a script",
      { ...npm, "package.json": '{"scripts":{"test":"tsc && docker run x"}}' },
      { test: "npm test" },
      /needs docker/,
    ],
    [
      "a browser",
      npm,
      { install: "npm ci && npx playwright install" },
      /needs?\. Run this project/,
    ],
  ])("AC3 of #235 explains %s", (_name, files, app, message) => {
    const run = () => resolve(files, { install: "npm ci", test: "npm test", ...app });
    expect(run).toThrow(message);
    expect(run).toThrow("nothing was installed");
  });

  it("AC3 of #235 names all problems at once", () => {
    const files = { ...npm, "yarn.lock": "", "package.json": '{"engines":{"node":"20"}}' };
    expect(() => resolve(files, { test: "make test" })).toThrow(
      /engines\.node[\s\S]*needs make[\s\S]*npm and yarn/,
    );
  });
});
