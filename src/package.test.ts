import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

const repo = join(import.meta.dirname, "..");
const stepSchema = z.strictObject({
  id: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const jobSchema = z.strictObject({
  needs: z.string().optional(),
  "runs-on": z.literal("ubuntu-latest"),
  "timeout-minutes": z.number(),
  permissions: z.record(z.string(), z.string()).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(stepSchema),
});
const readWorkflow = (name: string) => readFileSync(join(repo, ".github/workflows", name), "utf8");
const source = readWorkflow("release.yml");
const release = z
  .strictObject({
    name: z.string(),
    on: z.unknown(),
    permissions: z.unknown(),
    jobs: z.strictObject({ build: jobSchema, publish: jobSchema, npm: jobSchema }),
  })
  .parse(parse(source));
const { build, publish, npm } = release.jobs;
const ci = z.object({ jobs: z.object({ check: jobSchema }) }).parse(parse(readWorkflow("ci.yml")));
const expression = (code: string) => `\u0024{{ ${code} }}`;

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-package-test-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("AC1 packs only the built code, its commit, the templates, the license, the readme and package.json", () => {
  // A file from an older build must not get into the package.
  mkdirSync(join(repo, "dist"), { recursive: true });
  writeFileSync(join(repo, "dist/old.test.js"), "");
  const file = join(root, "packed.tgz");
  execFileSync("pnpm", ["pack", "--out", file], { cwd: repo, stdio: "pipe" });
  const packed = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).trim().split("\n");
  const code = readdirSync(join(repo, "src"), { recursive: true, encoding: "utf8" })
    .filter((name) => /(?<!\.(test|spec|fake))\.ts$/.test(name))
    .map((name) => `package/dist/${name.replace(/\.ts$/, ".js")}`);
  const templates = readdirSync(join(repo, "templates"), { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => `package${join(one.parentPath, one.name).slice(repo.replace(/\/$/, "").length)}`);
  // npm and pnpm always add the readme.
  const added = ["dist/commit", ".github/ISSUE_TEMPLATE/story.md"];
  const rest = [...added, "LICENSE", "README.md", "package.json"].map((name) => `package/${name}`);
  // The page is built, and its files have a hash in their names.
  const page = ["index.html", "assets/index-HASH.js", "assets/index-HASH.css"];
  const fonts = [
    "archivo-latin-standard-normal",
    "ibm-plex-mono-latin-400-normal",
    "ibm-plex-mono-latin-500-normal",
  ].map((name) => `assets/${name}-HASH.woff2`);
  const logos = ["logo-dark", "logo-light", "mark-dark"].map((name) => `assets/${name}-HASH.svg`);
  expect(
    packed
      .map((name) =>
        name.replace(
          /(?<=\/assets\/(?:index|logo-dark|logo-light|mark-dark|[\w-]+-normal))-[\w-]{8}(?=\.)/,
          "-HASH",
        ),
      )
      .sort(),
  ).toEqual(
    [
      ...code,
      ...templates,
      ...rest,
      ...[...page, ...logos, ...fonts].map((name) => `package/dist/ui/${name}`),
    ].sort(),
  );
  const { dependencies } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  expect(Object.keys(dependencies)).toEqual([
    "@hono/node-server",
    "@lydell/node-pty",
    "hono",
    "yaml",
    "zod",
  ]);
  // `forge init` accepts only a clean id, so a package built with uncommitted changes asks for one.
  const commit = execFileSync("tar", ["-xzOf", file, "package/dist/commit"], { encoding: "utf8" });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  expect([head, `${head}-dirty`]).toContain(commit.trim());
}, 60_000);

it("AC2 CI and the release install the package in an empty folder and run it", () => {
  const install = [
    'pnpm pack --out "$RUNNER_TEMP/forge.tgz"',
    'cd "$(mktemp -d)"\nnpm install --global "$RUNNER_TEMP/forge.tgz"\nforge --help\n',
  ];
  for (const { steps } of [ci.jobs.check, build]) {
    const commands = steps.map(({ run }) => run);
    const start = commands.indexOf(install[0]);
    expect(commands.slice(start, start + 2)).toEqual(install);
  }
});

it("AC3 starts on a tag, and the jobs that can write only upload the package", () => {
  expect(release.on).toEqual({ push: { tags: ["v*"] } });
  expect(release.permissions).toEqual({});
  expect(build.permissions).toEqual({ contents: "read" });
  expect(build.steps[0]?.with).toEqual({ "persist-credentials": false });
  expect(publish.permissions).toEqual({ contents: "write" });
  expect(publish.needs).toBe("build");
  // Every step with all its values, so that nothing can change the package after it was tried.
  const list = ({ steps }: typeof build) =>
    steps.map(({ id: _, uses, run, ...rest }) => [uses?.split("@")[0] ?? run?.trim(), rest]);
  const temp = expression("runner.temp");
  const files = `${temp}/forge.tgz\n${temp}/notes.md\n`;
  expect(list(build)).toEqual([
    ["actions/checkout", { with: { "persist-credentials": false } }],
    [
      "actions/setup-node",
      { with: { "node-version-file": ".nvmrc", "package-manager-cache": false } },
    ],
    [expect.stringMatching(/^version=/), {}],
    [expect.stringMatching(/^version=.*\nawk /), {}],
    ["corepack enable pnpm", {}],
    ["pnpm install --frozen-lockfile", {}],
    ["pnpm check", {}],
    ['pnpm pack --out "$RUNNER_TEMP/forge.tgz"', {}],
    [expect.stringMatching(/^cd "\$\(mktemp -d\)"\n/), {}],
    [
      "actions/upload-artifact",
      { with: { name: "package", path: files, "if-no-files-found": "error" } },
    ],
  ]);
  expect(build.outputs).toEqual({ artifact: expression("steps.save.outputs.artifact-id") });
  const artifact = expression("needs.build.outputs.artifact");
  const download = ["actions/download-artifact", { with: { "artifact-ids": artifact } }];
  expect(list(publish)).toEqual([
    download,
    [
      expect.stringMatching(/^url=[^\n]+\nprintf [^\n]+\ncase [^\n]+\ngh release create /),
      { env: { GH_TOKEN: expression("github.token") } },
    ],
  ]);
  expect(npm.permissions).toEqual({ "id-token": "write" });
  expect(npm.needs).toBe("build");
  expect(list(npm)).toEqual([
    ["actions/setup-node", { with: { "node-version": 24, "package-manager-cache": false } }],
    download,
    [expect.stringMatching(/^case [\s\S]+\nesac\nnpm stage publish [^\n]+$/), {}],
  ]);
  expect(source.match(/secrets\b|github\b(?=.*token)/g)).toHaveLength(1);
  for (const { uses, run } of [...build.steps, ...publish.steps, ...npm.steps]) {
    if (uses) expect(uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    // The tag reaches the shell only as a variable.
    expect(run ?? "").not.toContain(expression("").slice(0, 3));
  }
});

it.each([
  ["v0.1.0-alpha.1", 0],
  ["v0.1.0-alpha.2", 1],
  ["0.1.0-alpha.1", 1],
  ["v$(touch hacked)", 1],
])("AC3 compares the tag %s with the version in package.json", (tag, status) => {
  const folder = mkdtempSync(join(root, "tag-"));
  writeFileSync(join(folder, "package.json"), '{ "type": "module", "version": "0.1.0-alpha.1" }');
  const script = build.steps.find(({ id }) => id === "tag")?.run ?? "exit 9";
  const env = { ...process.env, GITHUB_REF_NAME: tag };
  const result = spawnSync("bash", ["-e", "-c", script], { cwd: folder, env, encoding: "utf8" });
  expect(result.status).toBe(status);
  expect(result.stdout.includes("::error::The tag is not v0.1.0-alpha.1")).toBe(status === 1);
  expect(readdirSync(folder)).toEqual(["package.json"]);
});

/** Runs a step with a program that only writes down how it was called. */
function runWith(program: string, script: string | undefined, tag: string, notes = "") {
  const folder = mkdtempSync(join(root, "step-"));
  const file = join(folder, "args");
  const fake = `#!/bin/sh\nprintf '%s\\0' "$@" > "$ARGS"\n`;
  writeFileSync(join(folder, program), fake, { mode: 0o755 });
  writeFileSync(join(folder, "notes.md"), notes);
  execFileSync("bash", ["-e", "-c", script ?? "exit 9"], {
    cwd: folder,
    env: {
      ARGS: file,
      GITHUB_REF_NAME: tag,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SERVER_URL: "https://github.com",
      PATH: `${folder}:${process.env.PATH}`,
    },
  });
  const args = readFileSync(file, "utf8").split("\0").slice(0, -1);
  return { args, notes: readFileSync(join(folder, "notes.md"), "utf8") };
}

it.each([
  ["v0.1.0-beta.1", "--prerelease"],
  ["v0.1.0", "--latest"],
])("AC3 makes the release %s with what changed and one command to install it", (tag, kind) => {
  const { args, notes } = runWith("gh", publish.steps[1]?.run, tag, "- A change.\n");
  expect(args).toEqual([
    ...["release", "create", tag, "forge.tgz", "--repo", "o/r", "--verify-tag"],
    ...[kind, "--title", `Forge ${tag}`, "--notes-file", "notes.md"],
  ]);
  const url = `https://github.com/o/r/releases/download/${tag}/forge.tgz`;
  expect(notes).toBe(
    `- A change.\n\n## Install\n\nWith Node 24 or newer:\n\n\`\`\`sh\nnpm install --global ${url}\n\`\`\`\n`,
  );
});

it.each([
  ["v0.1.0-beta.1", "beta"],
  ["v0.1.0-alpha.11", "alpha"],
  ["v0.1.0", "latest"],
])("AC1 of #23 only stages %s on npm, with the tag %s", (version, tag) => {
  const { args } = runWith("npm", npm.steps[2]?.run, version);
  expect(args).toEqual(["stage", "publish", "./forge.tgz", "--tag", tag, "--ignore-scripts"]);
});

it("AC1 of #23 takes the notes of the version from the changelog, and stops without them", () => {
  const script = build.steps.find(({ run }) => run?.includes("awk"))?.run ?? "exit 9";
  const notesFor = (version: string) => {
    const folder = mkdtempSync(join(root, "notes-"));
    writeFileSync(join(folder, "package.json"), JSON.stringify({ version }));
    writeFileSync(
      join(folder, "CHANGELOG.md"),
      "# Changelog\n\n## 0.1.0-beta.10\n\n- Ten\n\n## 0.1.0-beta.1\n\n### New\n\n- One\n\n## 0.1.0-beta.0\n\n",
    );
    const env = { ...process.env, RUNNER_TEMP: folder };
    const { status, stdout } = spawnSync("bash", ["-e", "-c", script], {
      ...{ cwd: folder, env, encoding: "utf8" },
    });
    return { status, stdout, notes: readFileSync(join(folder, "notes.md"), "utf8").trim() };
  };
  expect(notesFor("0.1.0-beta.1")).toMatchObject({ status: 0, notes: "### New\n\n- One" });
  for (const version of ["0.1.0-beta.0", "0.1.0", "0x1.0-beta.1"]) {
    const { status, stdout } = notesFor(version);
    expect([status, stdout.includes("::error::CHANGELOG.md has nothing")]).toEqual([1, true]);
  }
});

it("AC1 of #23 has the name and the repo that npm checks for the provenance", () => {
  const json = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  expect(json).toMatchObject({
    name: "@albertocanojaen/forge",
    bin: { forge: "dist/cli.js" },
    // Without it, npm takes a name with an account for a private package.
    publishConfig: { access: "public" },
    repository: { url: "git+https://github.com/albertocanojaen/forge.git" },
  });
  expect(json).not.toHaveProperty("private");
});
