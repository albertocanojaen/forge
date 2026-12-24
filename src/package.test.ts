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
    jobs: z.strictObject({ build: jobSchema, publish: jobSchema }),
  })
  .parse(parse(source));
const { build, publish } = release.jobs;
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

it("AC3 starts on a tag, and the job that can write only uploads the package", () => {
  expect(release.on).toEqual({ push: { tags: ["v*"] } });
  expect(release.permissions).toEqual({});
  expect(build.permissions).toEqual({ contents: "read" });
  expect(build.steps[0]?.with).toEqual({ "persist-credentials": false });
  expect(publish.permissions).toEqual({ contents: "write" });
  expect(publish.needs).toBe("build");
  // Every step with all its values, so that nothing can change the package after it was tried.
  const list = ({ steps }: typeof build) =>
    steps.map(({ id: _, uses, run, ...rest }) => [uses?.split("@")[0] ?? run?.trim(), rest]);
  const file = `${expression("runner.temp")}/forge.tgz`;
  expect(list(build)).toEqual([
    ["actions/checkout", { with: { "persist-credentials": false } }],
    [
      "actions/setup-node",
      { with: { "node-version-file": ".nvmrc", "package-manager-cache": false } },
    ],
    [expect.stringMatching(/^version=/), {}],
    ["corepack enable pnpm", {}],
    ["pnpm install --frozen-lockfile", {}],
    ["pnpm check", {}],
    ['pnpm pack --out "$RUNNER_TEMP/forge.tgz"', {}],
    [expect.stringMatching(/^cd "\$\(mktemp -d\)"\n/), {}],
    [
      "actions/upload-artifact",
      { with: { name: "package", path: file, "if-no-files-found": "error" } },
    ],
  ]);
  expect(build.outputs).toEqual({ artifact: expression("steps.save.outputs.artifact-id") });
  const artifact = expression("needs.build.outputs.artifact");
  const notes = [
    "Install it with Node 24 or newer:",
    "",
    "\\`\\`\\`sh",
    "npm install --global $url",
  ];
  expect(list(publish)).toEqual([
    ["actions/download-artifact", { with: { "artifact-ids": artifact } }],
    [
      [
        'url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/download/$GITHUB_REF_NAME/forge.tgz"',
        'gh release create "$GITHUB_REF_NAME" forge.tgz --repo "$GITHUB_REPOSITORY" --verify-tag \\',
        `  --prerelease --title "Forge $GITHUB_REF_NAME" --notes "${notes.join("\n")}`,
        '\\`\\`\\`"',
      ].join("\n"),
      { env: { GH_TOKEN: expression("github.token") } },
    ],
  ]);
  expect(source.match(/secrets\b|github\b(?=.*token)/g)).toHaveLength(1);
  for (const { uses, run } of [...build.steps, ...publish.steps]) {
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

it("AC3 makes a pre-release with the package and one command to install it", () => {
  const bin = mkdtempSync(join(root, "bin-"));
  const args = join(bin, "args");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nprintf '%s\\0' "$@" > "$ARGS"\n`, { mode: 0o755 });
  execFileSync("bash", ["-e", "-c", publish.steps[1]?.run ?? "exit 9"], {
    env: {
      ARGS: args,
      GITHUB_REF_NAME: "v0.1.0-alpha.1",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SERVER_URL: "https://github.com",
      PATH: `${bin}:${process.env.PATH}`,
    },
  });
  const url = "https://github.com/o/r/releases/download/v0.1.0-alpha.1/forge.tgz";
  expect(readFileSync(args, "utf8").split("\0").slice(0, -1)).toEqual([
    ...["release", "create", "v0.1.0-alpha.1", "forge.tgz", "--repo", "o/r", "--verify-tag"],
    ...["--prerelease", "--title", "Forge v0.1.0-alpha.1", "--notes"],
    `Install it with Node 24 or newer:\n\n\`\`\`sh\nnpm install --global ${url}\n\`\`\``,
  ]);
});
