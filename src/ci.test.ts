import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

const repo = join(import.meta.dirname, "..");
const script: string = join(repo, "scripts/needs-server-tests.mjs");
const { needsServerTests } = z
  .object({ needsServerTests: z.custom<(root: string, changed: string[]) => boolean>() })
  .parse(await import(script));
const step = z.object({
  id: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
});
const { steps } = z
  .object({ jobs: z.object({ templates: z.object({ steps: z.array(step) }) }) })
  .parse(parse(readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8"))).jobs.templates;

it.each([
  "README.md",
  "src/local/review.ts",
  "src/server/ui.ts",
  "apps/studio-web/main.tsx",
  "src/scaffold.test.ts",
])("AC1 of #329 needs no server test after a change of %s", (path) => {
  expect(needsServerTests(repo, [path])).toBe(false);
});

it.each([
  "templates/product/template.json",
  "scripts/try-server.sh",
  "scripts/needs-server-tests.mjs",
  ".github/workflows/ci.yml",
  "pnpm-lock.yaml",
  // Not named anywhere: found by its imports, some of them over several files.
  ...["src/scaffold.ts", "src/templates.ts", "src/core/template.ts", "src/core/config.ts"],
])("AC2 of #329 needs the server tests after a change of %s", (path) => {
  expect(needsServerTests(repo, ["README.md", path])).toBe(true);
});

/** Runs the step of the workflow in a folder with a stand-in for the script. */
function decide(event: string, code: string): string {
  const root = mkdtempSync(join(tmpdir(), "forge-ci-test-"));
  try {
    execFileSync("mkdir", [join(root, "scripts")]);
    writeFileSync(join(root, "scripts/needs-server-tests.mjs"), code);
    const run = steps.find(({ id }) => id === "server")?.run ?? "exit 1";
    const env = { PATH: process.env.PATH, EVENT: event, GITHUB_OUTPUT: join(root, "out") };
    execFileSync("bash", ["-e", "-c", run], { cwd: root, env, stdio: "pipe" });
    return readFileSync(join(root, "out"), "utf8").trim();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("AC1 AC2 of #329 skips them only when the script says so on a pull request", () => {
  const no = 'console.log("false")';
  expect(decide("pull_request", no)).toBe("needed=false");
  expect(decide("pull_request", 'console.log("true")')).toBe("needed=true");
  expect(decide("push", no)).toBe("needed=true");
  expect(decide("pull_request", "process.exit(1)")).toBe("needed=true");
  const slow = steps.filter(({ run }) => /scripts\/try-(deploy|server)\.sh/.test(run ?? ""));
  expect(slow).toHaveLength(2);
  for (const one of slow) expect(one.if).toContain("steps.server.outputs.needed != 'false'");
});
