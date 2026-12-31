import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fakeCatalog } from "../core/harness.fake.js";
import { type Choice, ENVIRONMENTS, HARNESS_SOURCE } from "../core/harness.js";
import { createApi } from "./api.js";
import { findUpdate, openHarness, previewHarness, readHarness } from "./harness.js";
import { fakeRepo } from "./repo.fake.js";

const SKILL = ".claude/skills/review/SKILL.md";
const review: Choice = {
  source: HARNESS_SOURCE,
  environments: ["claude-code"],
  bundles: { review: { mcps: ["docs"] } },
};

/** One GitHub, whose repo is also the catalog. */
function make(files: Record<string, string>, catalog = fakeCatalog()) {
  const github = fakeRepo({ ...catalog, ...files });
  const api = createApi({ token: async () => "t", fetch: github.send });
  const base = { branch: "main", sha: github.sha };
  const open = async (choice = review, replace: string[] = []) => {
    await openHarness(api, "o/r", { base, commit: github.sha, choice, replace });
    const body = github.writes.find(({ path }) => path === "git/trees")?.body;
    const tree = body?.tree as { path: string; content?: string; sha?: null }[];
    const texts = Object.fromEntries(tree.map((one) => [one.path, one.content ?? one.sha]));
    return { texts, pull: github.writes.find(({ path }) => path === "pulls")?.body };
  };
  return { api, base, open, sha: github.sha };
}

it("AC1 names the bundles, what the repo has and the programs that it is for", async () => {
  const state = await readHarness(make({ "CLAUDE.md": "x", ".vscode/mcp.json": "{}" }).api, "o/r");
  expect(state.installed).toBeUndefined();
  expect(state.found).toEqual(["claude-code", "copilot"]);
  expect(state.bundles.map(({ id, step }) => [id, step])).toEqual([
    ["review", "Review"],
    ["build", "Build"],
  ]);
});

it("AC2 shows each file with its difference, and writes nothing", async () => {
  const { api, base, sha } = make({ [SKILL]: "mine\n" });
  const { changes, todo } = await previewHarness(api, "o/r", { base, commit: sha, choice: review });
  expect(changes).toEqual([
    { name: ".claude/rules/tests.md", state: "new", content: "Test it.\n" },
    { name: SKILL, state: "yours", content: "one\n", diff: "-mine\n+one\n " },
    { name: ".mcp.json: mcpServers.docs", state: "new", content: expect.any(String) },
  ]);
  expect(todo).toContain("Set DOCS_TOKEN on your computer, for docs.");
});

it("AC2 of #194 says which files the format check of a repo has to leave out", async () => {
  const todo = async (files: Record<string, string>) => {
    const { api, base, sha } = make(files);
    const wish = { base, commit: sha, choice: review };
    return (await previewHarness(api, "o/r", wish)).todo.filter((one) => one.startsWith("Leave"));
  };
  expect(await todo({})).toEqual([]);
  expect(await todo({ "biome.json": "{}" })).toEqual([
    "Leave .claude, .mcp.json out in biome.json, or Biome can fail on files of the harness.",
  ]);
  const ignored = { ".prettierrc": "{}", ".prettierignore": ".claude\n.mcp.json\n" };
  expect(await todo(ignored)).toEqual([]);
  // The settings of our own template need nothing more, for any program.
  const { api, base, sha } = make({
    "biome.json": readFileSync("templates/product/base/biome.json", "utf8"),
  });
  const environments = Object.keys(ENVIRONMENTS) as Choice["environments"];
  const choice = { ...review, environments, bundles: { review: { mcps: [] } } };
  const wish = { base, commit: sha, choice };
  const { todo: left } = await previewHarness(api, "o/r", wish);
  expect(left.filter((one) => one.startsWith("Leave"))).toEqual([]);
});

it("AC3 opens a pull request to the branch of the work, with the files, the choice and the lock", async () => {
  const { api, open } = make({ "forge.yml": "base_branch: staging\n", ".mcp.json": '{ "a": 1 }' });
  expect((await readHarness(api, "o/r")).base.branch).toBe("staging");
  const { texts, pull } = await open();
  expect(Object.keys(texts).sort()).toEqual([
    ".claude/rules/tests.md",
    SKILL,
    ".forge/harness.lock",
    ".forge/harness.yml",
    ".mcp.json",
  ]);
  expect(JSON.parse(texts[".mcp.json"] ?? "")).toMatchObject({ a: 1, mcpServers: { docs: {} } });
  expect(pull?.body).toContain("- review");
});

it("AC4 keeps a file that somebody changed, unless they chose to replace it", async () => {
  const kept = await make({ [SKILL]: "mine\n" }).open();
  expect(kept.texts).not.toHaveProperty([SKILL]);
  expect(kept.texts[".forge/harness.lock"]).toContain("kept: true");
  expect(kept.pull?.body).toContain(`These stay as you wrote them:\n\n- \`${SKILL}\``);
  expect((await make({ [SKILL]: "mine\n" }).open(review, [SKILL])).texts[SKILL]).toBe("one\n");
});

it("AC5 says that there is a newer version, and removes what nobody wants", async () => {
  const { texts } = await make({}).open();
  const files = Object.fromEntries(Object.entries(texts).map(([path, text]) => [path, text ?? ""]));
  const now = make(files);
  expect((await readHarness(now.api, "o/r")).installed?.newest).toBe(true);
  await expect(now.open()).rejects.toThrow("has all of this already");
  expect(await findUpdate(now.api, "o/r")).toBeUndefined();
  // A commit that raises no version changes nothing for a repo.
  const lock = files[".forge/harness.lock"]?.replace(/commit: a+/, `commit: ${"b".repeat(40)}`);
  const later = { ...files, ".forge/harness.lock": lock ?? "" };
  expect((await readHarness(make(later).api, "o/r")).installed?.newest).toBe(true);
  const old = make(later, fakeCatalog({ version: "2.0.0" }));
  expect((await readHarness(old.api, "o/r")).installed).toMatchObject({
    ...{ newest: false, version: "1.0.0" },
  });
  expect(await findUpdate(old.api, "o/r")).toEqual({ has: "1.0.0", version: "2.0.0" });
  const gone = await old.open({ ...review, bundles: {} });
  expect(Object.values(gone.texts)).toEqual(Object.keys(files).map(() => null));
});

it("looks for no update without bundles, or with a harness from a folder", async () => {
  expect(await findUpdate(make({}).api, "o/r")).toBeUndefined();
  const choice = "source: ../my-harness\nenvironments: [claude-code]\nbundles: {}\n";
  expect(await findUpdate(make({ ".forge/harness.yml": choice }).api, "o/r")).toBeUndefined();
});

it("AC1 AC3 of #233 shows and opens the files of a level", async () => {
  const { api, base, sha, open } = make({}, fakeCatalog({ levels: true }));
  const choice: Choice = { ...review, level: "economy" };
  const { changes } = await previewHarness(api, "o/r", { base, commit: sha, choice });
  const agent = { name: ".claude/agents/reader.md", state: "new", content: "model: small\n" };
  expect(changes).toContainEqual(agent);
  const { texts } = await open(choice);
  expect(texts[agent.name]).toBe(agent.content);
  expect(texts[".forge/harness.yml"]).toContain("level: economy");
});

it("AC2 of #233 reads a lock from before the levels", async () => {
  // How Forge made the hash of a choice before.
  const old = [HARNESS_SOURCE, ["claude-code"], [["review", ["docs"]]]];
  const choice = createHash("sha256").update(JSON.stringify(old)).digest("hex");
  const { texts } = await make({}, fakeCatalog({ levels: true })).open();
  expect(texts[".forge/harness.lock"]).toContain(`choice: ${choice}`);
});

it("AC2 of #346 says which package of the repo a bundle is for, and installs nothing", async () => {
  const files = {
    "package.json": '{ "workspaces": ["apps/*"], "devDependencies": { "other": "1" } }',
    "apps/web/package.json": '{ "dependencies": { "next": "16" } }',
  };
  const catalog = fakeCatalog({ packages: ["gone", "next"] });
  const { bundles, installed } = await readHarness(make(files, catalog).api, "o/r");
  expect(bundles.map(({ id, fits }) => [id, fits])).toEqual([
    ["review", undefined],
    ["build", { name: "next", folder: "apps/web" }],
  ]);
  expect(installed).toBeUndefined();
  // A file that is not right gives no advice, and the page still opens.
  const wrong = await readHarness(make({ "package.json": "{" }, catalog).api, "o/r");
  expect(wrong.bundles.some(({ fits }) => fits)).toBe(false);
});

it("AC4 AC6 of #434 offers only templates whose parts are in this catalog", async () => {
  const mine = (name: string, id: string, source = "o/r") => ({
    ...{ name, source, bundles: { [id]: { mcps: [] } } },
  });
  const saved = [mine("Mine", "review"), mine("Gone", "old"), mine("Other", "review", "o/other")];
  const names = async (steps: string[]) => {
    const { api } = make({}, fakeCatalog({ steps }));
    return (await readHarness(api, "o/r", "o/r", saved)).templates.map(({ name }) => name);
  };
  expect(await names([])).toEqual(["Build and review", "Mine"]);
  expect(await names(["fix", "verify"])).toEqual([
    ...["Build and review", "Build, fix and prove", "Mine"],
  ]);
});
