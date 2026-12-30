import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { packagesJob } from "./packages-job.js";

let root: string;
const at = (...path: string[]) => join(root, ...path);
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: at("checkout"),
    encoding: "utf8",
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-packages-test-"));
  for (const name of ["checkout/apps/worker", "work", "bin"])
    mkdirSync(at(name), { recursive: true });
  writeFileSync(at("checkout/package.json"), "{}\n");
  writeFileSync(at("checkout/pnpm-lock.yaml"), "old\n");
  writeFileSync(at("checkout/apps/worker/package.json"), '{ "dependencies": {} }\n');
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  const criteria = [{ id: "AC1", text: "x" }];
  const item = { issue: 9, title: "t", story: "s", criteria, readFirst: "", outOfScope: "" };
  const baseSha = git("rev-parse", "HEAD").trim();
  writeFileSync(at("work-item.json"), JSON.stringify({ ...item, baseSha }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the job on what the agent wrote in the package.json of the worker. */
async function update(script: string, environment = {}) {
  const file = "checkout/apps/worker/package.json";
  writeFileSync(
    at(file),
    '{ "dependencies": { "zod": "^4.0.0", "sharp": "latest", "-x": "latest" } }\n',
  );
  writeFileSync(at("work/changes.patch"), git("diff"));
  git("checkout", "--quiet", ".");
  writeFileSync(at("bin/pnpm"), `#!/bin/bash\n${script}\n`);
  chmodSync(at("bin/pnpm"), 0o755);
  const asked: string[] = [];
  const lines: string[] = [];
  const code = await packagesJob({
    environment: {
      PATH: `${at("bin")}:${process.env.PATH}`,
      FORGE_CHECKOUT: at("checkout"),
      ...environment,
    },
    folder: root,
    log: (line) => lines.push(line),
    newest: (name) => {
      asked.push(name);
      return "0.35.1";
    },
  });
  const patch = at("changes.patch");
  const text = existsSync(patch) ? readFileSync(patch, "utf8") : undefined;
  return { code, asked, patch: text, log: lines.join("\n") };
}

it("AC2 of #361 puts in the newest version and the lockfile, and nothing else", async () => {
  const { code, asked, patch } = await update(
    'echo "$@" > pnpm-lock.yaml; mkdir node_modules; echo x > node_modules/a; echo x > package.json',
  );
  expect({ code, asked }).toEqual({ code: 0, asked: ["sharp"] });
  expect(patch).toContain(
    '+{ "dependencies": { "zod": "^4.0.0", "sharp": "^0.35.1", "-x": "latest" } }',
  );
  expect(patch).toContain("+install --lockfile-only --no-frozen-lockfile --ignore-scripts");
  expect(patch?.match(/^diff --git a\/(\S+)/gm)).toEqual([
    "diff --git a/apps/worker/package.json",
    "diff --git a/pnpm-lock.yaml",
  ]);
});

it("AC4 of #361 leaves the patch of the agent as it is when the lockfile cannot be updated", async () => {
  const { code, patch, log } = await update("exit 1");
  expect({ code, patch }).toEqual({ code: 0, patch: undefined });
  expect(log).toContain("The lockfile was not updated");
});

it.each(["ANTHROPIC_API_KEY", "GITHUB_TOKEN"])("AC2 of #361 stops when %s is set", async (name) => {
  const { code, patch, log } = await update("true", { [name]: "secret-value" });
  expect({ code, patch }).toEqual({ code: 1, patch: undefined });
  expect(log).toContain(`${name} is set`);
  expect(log).not.toContain("secret-value");
});
