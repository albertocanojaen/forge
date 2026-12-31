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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  return run(script, environment);
}

/** Runs the job on the patch in "work", with `script` as pnpm. */
async function run(script: string, environment = {}) {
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

describe("app.format", () => {
  const PNPM = `case "$1 $2" in
  "install --frozen-lockfile") echo installed > installed ;;
  "run format") [ -f installed ] || exit 1
    for f in src/*.ts; do echo sorted > "$f"; done
    rm src/link.ts; ln -s /etc/hostname src/link.ts ;;
  *) exit 1 ;;
esac`;
  /** The agent changes one file, and adds two. The formatter changes every file. */
  const format = async (script = PNPM, config = "app: { format: pnpm run format }\n") => {
    mkdirSync(at("checkout/src"));
    writeFileSync(at("checkout/forge.yml"), config);
    for (const name of ["a", "other"]) writeFileSync(at(`checkout/src/${name}.ts`), "old\n");
    git("add", "--all");
    git("commit", "--quiet", "--message", "code");
    const item = JSON.parse(readFileSync(at("work-item.json"), "utf8"));
    const baseSha = git("rev-parse", "HEAD").trim();
    writeFileSync(at("work-item.json"), JSON.stringify({ ...item, baseSha }));
    for (const name of ["a", "new", "link"]) {
      writeFileSync(at(`checkout/src/${name}.ts`), "mixed\n");
    }
    git("add", "--all", "--intent-to-add");
    writeFileSync(at("work/changes.patch"), git("diff"));
    git("reset", "--quiet", "--hard");
    git("clean", "--quiet", "--force");
    return run(script);
  };

  it("AC1 of #424 formats only the files that the agent changed, and follows no link", async () => {
    const { code, patch = "", log } = await format();
    expect(code).toBe(0);
    expect(log).toContain("have the format of the project");
    expect(patch.match(/^diff --git a\/(\S+)/gm)).toEqual(
      ["a", "link", "new"].map((name) => `diff --git a/src/${name}.ts`),
    );
    expect(patch.match(/^\+(sorted|mixed)$/gm)).toEqual(["+sorted", "+mixed", "+sorted"]);
    expect(patch).not.toContain("120000");
  });

  it("AC1 of #424 takes what the formatter wrote, also when it ends with an error", async () => {
    const { patch, log } = await format(`${PNPM}\n[ "$1" = install ]`);
    expect(patch?.match(/^\+(sorted|mixed)$/gm)).toEqual(["+sorted", "+mixed", "+sorted"]);
    expect(log).toContain("not everything is right yet");
  });

  it("AC2 of #424 leaves the work of the agent as it was when the install fails", async () => {
    const { code, patch, log } = await format("exit 3");
    expect({ code, patch }).toEqual({ code: 0, patch: undefined });
    expect(log).toContain('The files were not formatted: "pnpm install --frozen-lockfile"');
  });

  it("AC5 of #424 runs nothing without a command", async () => {
    const { code, patch } = await format(PNPM, "version: 1\n");
    expect({ code, patch }).toEqual({ code: 0, patch: undefined });
  });
});

it.each(["ANTHROPIC_API_KEY", "GITHUB_TOKEN"])("AC2 of #361 stops when %s is set", async (name) => {
  const { code, patch, log } = await update("true", { [name]: "secret-value" });
  expect({ code, patch }).toEqual({ code: 1, patch: undefined });
  expect(log).toContain(`${name} is set`);
  expect(log).not.toContain("secret-value");
});
