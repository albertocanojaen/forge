import { expect, it } from "vitest";
import { isPackageFile, lockCommand, newPackages } from "./new-packages.js";

const at = (folder: string, content: unknown) => ({ folder, packageJson: JSON.stringify(content) });

it("AC3 of #361 names each package that is new or has another version, with its folder", () => {
  const before = [
    at("", { devDependencies: { turbo: "^2.0.0" } }),
    at("apps/worker", { dependencies: { zod: "^4.0.0", pino: "^9.0.0" } }),
  ];
  const after = [
    at("", { devDependencies: { turbo: "^2.0.0" } }),
    at("apps/worker", {
      dependencies: { zod: "^4.1.0", sharp: "^0.35.0", "@app/db": "workspace:*" },
    }),
    at("packages/new", { devDependencies: { zod: "^4.0.0" } }),
    { folder: "packages/broken", packageJson: "{" },
  ];
  expect(newPackages(before, after)).toEqual([
    { name: "zod", version: "^4.1.0", folder: "apps/worker", before: "^4.0.0" },
    { name: "sharp", version: "^0.35.0", folder: "apps/worker" },
    { name: "zod", version: "^4.0.0", folder: "packages/new" },
  ]);
  expect(newPackages(before, before)).toEqual([]);
});

it.each([
  [
    "pnpm install --frozen-lockfile",
    "pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts",
  ],
  ["npm ci && npx playwright install", "npm install --package-lock-only --ignore-scripts"],
  [
    "corepack enable yarn && yarn install --immutable",
    "corepack enable yarn && yarn install --mode=update-lockfile",
  ],
  [
    "corepack enable yarn && yarn install --frozen-lockfile",
    "corepack enable yarn && yarn install --ignore-scripts",
  ],
  [
    "npm install --global bun@1.3.0 && bun install --frozen-lockfile",
    "npm install --global bun@1.3.0 && bun install --lockfile-only --ignore-scripts",
  ],
  ["pip install -r requirements.txt", undefined],
])("AC2 of #361 makes the command for the lockfile from %s", (install, lock) => {
  expect(lockCommand(install)).toBe(lock);
});

it("AC2 of #361 knows the files that say which packages a repo uses", () => {
  const files = ["package.json", "apps/web/package.json", "pnpm-workspace.yaml", "my-package.json"];
  expect(files.filter(isPackageFile)).toEqual(files.slice(0, 3));
});
