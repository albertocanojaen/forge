#!/usr/bin/env node
// Says if a change can break the two slow server tests of ci.yml, try-deploy.sh and try-server.sh:
//   node scripts/needs-server-tests.mjs HEAD^1     prints "true" or "false"
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const START = "scripts/try-template.mjs";
const ALWAYS = [/^templates\//, /^scripts\/(try-|needs-server-tests)/, /^\.github\/workflows\/ci\.yml$/];
const TOOLS = [/^package\.json$/, /^pnpm-(lock|workspace)\.yaml$/, /^\.nvmrc$/, /^tsconfig[\w.]*\.json$/];

/** All files whose code makes the project that the tests deploy. Imports of only types do not run. */
export function filesBehind(root, start = START) {
  const found = new Set();
  const visit = (path) => {
    if (found.has(path)) return;
    found.add(path);
    const text = readFileSync(join(root, path), "utf8");
    for (const [, types, name] of text.matchAll(/^(?:import|export)\s+(type\s)?(?:[^"';]*?\sfrom\s+)?"(\.[^"]+)"/gm)) {
      if (types) continue;
      const file = normalize(join(dirname(path), name)).replace(/^dist\//, "src/");
      visit(existsSync(join(root, file)) ? file : file.replace(/\.js$/, ".ts"));
    }
  };
  visit(start);
  return found;
}

export function needsServerTests(root, changed) {
  const behind = filesBehind(root);
  return changed.some((path) => behind.has(path) || [...ALWAYS, ...TOOLS].some((one) => one.test(path)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = ["diff", "--name-only", "--no-renames", "-z", process.argv[2] ?? "", "HEAD", "--"];
  const changed = execFileSync("git", git, { encoding: "utf8" }).split("\0").filter(Boolean);
  console.log(needsServerTests(process.cwd(), changed));
}
