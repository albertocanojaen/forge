import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";
import { parseConfig } from "./core/config.js";
import { criteriaIn } from "./core/criteria.js";
import type { Restriction } from "./core/restrictions.js";
import { type Run, runProgram, scaffold } from "./scaffold.js";
import { createTemplates } from "./templates.js";

let parent: string;
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), "forge-scaffold-"));
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

const own = { commit: "c".repeat(64), story: "story\n" };
const PASSED = report("");
function report(inside: string) {
  return `<testsuites><testsuite name="a"><testcase name="counts">${inside}</testcase></testsuite></testsuites>`;
}

const make = (
  run: Run,
  id = "web",
  parts: string[] = [],
  onStep = (_: string) => {},
  restrictions: Restriction[] = [],
  mcp: string[] = [],
) =>
  scaffold({
    parent,
    plan: {
      brief: "A shop.",
      project: { name: "shop", template: id, parts, mcp },
      decisions: [{ topic: "data", choice: "Postgres", why: "Orders." }],
      restrictions,
      stories: [],
    },
    template: createTemplates().read(id),
    own,
    run,
    onStep,
  });

/** Writes the results that the tests of the project would write. */
function fakes(results: Record<string, string>) {
  const calls: string[] = [];
  const run: Run = async (program, args, folder) => {
    calls.push([program, ...args].join(" "));
    if (program !== "sh") return;
    for (const [path, xml] of Object.entries(results)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), xml);
    }
  };
  return { calls, run };
}

it("AC5 of #123 makes the project with its decisions, its tests and the files of Forge", async () => {
  const { calls, run } = fakes({ "reports/junit.xml": PASSED });
  mkdirSync(join(parent, "shop"));
  writeFileSync(join(parent, "shop/old"), "");
  const steps: string[] = [];
  const folder = await make(run, "web", [], (step) => void steps.push(step));
  const read = (path: string) => readFileSync(join(folder, path), "utf8");
  expect(existsSync(join(folder, "old"))).toBe(false);
  expect(steps[1]).toBe(`Running ${calls[0]}`);
  // The only command with a shell has no text of the plan.
  expect(calls.filter((call) => call.startsWith("sh "))).toEqual([
    'sh -c npm test -- --reporter=default --reporter=junit --outputFile.junit="$PWD/reports/junit.xml"',
  ]);
  expect(read("docs/ARCHITECTURE.md")).toContain("**Postgres**");
  expect(read("AGENTS.md")).toContain("docs/ARCHITECTURE.md");
  expect(read("package.json")).toContain('"name": "shop"');
  expect(read("forge.yml")).toContain("install: npm ci");
  expect(read(".github/workflows/forge.yml")).toContain(own.commit);
  expect(read(".github/ISSUE_TEMPLATE/story.md")).toBe("story\n");
  // It must not be proof for the first criterion of a story.
  expect(criteriaIn(read("src/App.test.tsx"))).toEqual([]);
});

it("runs the tests in every folder of a package", () => {
  const { base, parts } = createTemplates().read("product");
  const commands = [base, ...parts.values()]
    .flatMap((files) => [...files])
    .filter(([path]) => /^(?:apps|packages)\/.+\/package\.json$|^tests\/package\.json$/.test(path))
    .map(([, text]) => JSON.parse(String(text)).scripts?.test)
    .filter((command) => command !== undefined);
  expect(commands).toHaveLength(8);
  // With quotes, because a shell reads "**" as one folder.
  for (const command of commands)
    expect(command).toMatch(/ --test "(?:src|app)\/\*\*\/\*\.test\.tsx?"$/);
});

it("AC1 of #194 leaves the files of the harness out of the format check", () => {
  cpSync("templates/product/base/biome.json", join(parent, "biome.json"));
  const biome = join(process.cwd(), "node_modules/.bin/biome");
  const check = (path: string) => {
    mkdirSync(dirname(join(parent, path)), { recursive: true });
    writeFileSync(join(parent, path), '{"a":\n1}');
    const { status } = spawnSync(biome, ["check", "--vcs-enabled=false"], { cwd: parent });
    rmSync(join(parent, path));
    return status;
  };
  const own = [".claude/skills/x/a.json", ".github/skills/x/a.json", ".opencode/skills/x/a.json"];
  for (const path of [...own, ".mcp.json", ".vscode/mcp.json", "opencode.json"])
    expect([path, check(path)]).toEqual([path, 0]);
  expect(check("apps/a.json")).toBe(1);
});

it("AC3 of #124 finds the results of every package that has tests", async () => {
  const files = ["apps/api", "apps/web", "packages/db", "tests"].map((one) => `${one}/junit.xml`);
  const results = Object.fromEntries(files.map((file) => [file, PASSED]));
  const folder = await make(fakes(results).run, "product", ["web"]);
  const { app } = parse(readFileSync(join(folder, "forge.yml"), "utf8"));
  expect(app.junit).toEqual(files);
  const missing = fakes({ ...results, "tests/junit.xml": report("<failure/>") });
  await expect(make(missing.run, "product", ["web"])).rejects.toThrow(
    "no passing test in tests/junit.xml",
  );
});

it.each([
  ["no report", {}],
  ["a failed test", { "reports/junit.xml": report("<failure/>") }],
])("AC3 of #115 refuses a project with %s", async (_, results: Record<string, string>) => {
  await expect(make(fakes(results).run)).rejects.toThrow("no passing test");
});

it("AC5 of #115 says which program failed, and why", async () => {
  const run: Run = (_, __, folder) => runProgram("sh", ["-c", "echo broken >&2; exit 3"], folder);
  await expect(make(run)).rejects.toThrow(/failed: broken/);
});

it("runs the tests of the project once more when Node itself crashed, and not a third time", async () => {
  const crash = "echo '# Fatal error in , line 0'; echo '# Check failed: x'; exit 1";
  const { run: works } = fakes({ "reports/junit.xml": PASSED });
  const crashing = (times: number) => {
    let tests = 0;
    const run: Run = async (program, args, folder) => {
      if (program === "sh" && ++tests <= times) await runProgram("sh", ["-c", crash], folder);
      else await works(program, args, folder);
    };
    return { run, tests: () => tests };
  };
  const once = crashing(1);
  const steps: string[] = [];
  await make(once.run, "web", [], (step) => steps.push(step));
  expect(once.tests()).toBe(2);
  expect(steps.at(-1)).toContain("once more");
  const always = crashing(9);
  await expect(make(always.run)).rejects.toThrow("Node itself crashed");
  expect(always.tests()).toBe(2);
});

const productFiles = (parts: string[]) =>
  Object.fromEntries(
    ["apps/api", "packages/db", ...(parts.includes("web") ? ["apps/web", "tests"] : [])].map(
      (one) => [`${one}/junit.xml`, PASSED],
    ),
  );

it("AC3 of #143 writes the restrictions of the template, its parts and the plan", async () => {
  const folder = await make(fakes(productFiles(["web"])).run, "product", ["web"], undefined, [
    { id: "no-moment", rule: "No moment.", checks: [{ kind: "packages", never: ["moment"] }] },
  ]);
  const read = (path: string) => readFileSync(join(folder, path), "utf8");
  const { restrictions } = parseConfig(read("forge.yml"));
  const ids = restrictions.map(({ id }) => id);
  expect(ids).toEqual(expect.arrayContaining(["apps-apart", "web-uses-the-api", "no-moment"]));
  expect(ids).not.toContain("own-data-only");
  for (const id of ids) {
    expect(read("AGENTS.md")).toContain(`- \`${id}\`: `);
    expect(read("docs/RESTRICTIONS.md")).toContain(`## ${id}\n`);
  }
  expect(read(".github/workflows/restrictions.yml")).toContain(`check.yml@${own.commit}`);
});

it("AC1 of #143 refuses a plan that breaks its template, or changes a restriction of it", async () => {
  const rule = {
    id: "no-nest",
    rule: "x",
    checks: [{ kind: "packages", never: ["@nestjs/core"] }],
  };
  const run = fakes(productFiles([])).run;
  await expect(make(run, "product", [], undefined, [rule as Restriction])).rejects.toThrow(
    '`"apps/api/package.json"` breaks `no-nest`',
  );
  await expect(
    make(run, "product", [], undefined, [{ id: "apps-apart", rule: "Do as you like." }]),
  ).rejects.toThrow("a plan cannot change it");
});

it("AC2 of #146 writes how the work goes, and points the agents to it", async () => {
  const folder = await make(fakes({ "reports/junit.xml": PASSED }).run);
  const text = readFileSync(join(folder, "docs/PROCESS.md"), "utf8");
  expect(text).toContain("### 8. End of the sprint");
  expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toContain("`docs/PROCESS.md`");
});

it("AC1 AC2 of #148 gives the chosen MCP servers to each agent, with names in the place of secrets", async () => {
  const { run } = fakes({ "reports/junit.xml": PASSED });
  const folder = await make(run, "web", [], undefined, [], ["github", "playwright"]);
  const read = (path: string) => readFileSync(join(folder, path), "utf8");
  expect(JSON.parse(read(".mcp.json")).mcpServers).toEqual({
    github: {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code puts the value there.
      headers: { Authorization: "Bearer ${GITHUB_MCP_TOKEN}" },
    },
    playwright: { command: "npx", args: ["--yes", "@playwright/mcp@0.0.88"] },
  });
  expect(JSON.parse(read("opencode.json")).mcp.servers).toEqual({
    github: {
      type: "remote",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer {env:GITHUB_MCP_TOKEN}" },
    },
    playwright: { type: "local", command: ["npx", "--yes", "@playwright/mcp@0.0.88"] },
  });
  expect(read(".codex/config.toml")).toBe(`[mcp_servers.github]
url = "https://api.githubcopilot.com/mcp/"
bearer_token_env_var = "GITHUB_MCP_TOKEN"

[mcp_servers.playwright]
command = "npx"
args = ["--yes","@playwright/mcp@0.0.88"]
`);
  expect(read("AGENTS.md")).toContain("Needs `GITHUB_MCP_TOKEN`.");
  await expect(make(run, "web", [], undefined, [], ["spy"])).rejects.toThrow("no MCP server");
});

it("AC1 of #347 each template names the key of GitHub as the harness does", async () => {
  const reports = ["reports", "apps/api", "packages/db"].map((one) => [`${one}/junit.xml`, PASSED]);
  for (const template of ["product", "web"]) {
    const { run } = fakes(Object.fromEntries(reports));
    const folder = await make(run, template, [], undefined, [], ["github"]);
    const text = readFileSync(join(folder, ".mcp.json"), "utf8");
    expect([template, text]).toEqual([template, expect.stringContaining("GITHUB_MCP_TOKEN")]);
  }
});

it("writes no file for MCP servers when the plan chose none", async () => {
  const folder = await make(fakes({ "reports/junit.xml": PASSED }).run);
  expect(existsSync(join(folder, ".mcp.json"))).toBe(false);
});
