import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeCatalog } from "./core/harness.fake.js";
import { createApi } from "./github/api.js";
import { fakeRepo } from "./github/repo.fake.js";
import { harness } from "./harness.js";

let root: string;
let repo: string;
const SKILL = ".claude/skills/review/SKILL.md";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-harness-"));
  repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  put(join(root, "catalog"), fakeCatalog());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(folder: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}
const read = (path: string) => readFileSync(join(repo, path), "utf8");
const all = () =>
  readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter((one) => !one.isDirectory())
    .map((one) => join(one.parentPath, one.name).slice(repo.length + 1))
    .sort();

const offline = createApi({
  token: async () => "t",
  fetch: () => Promise.reject(new Error("no network")),
});
/** Answers each question with the next one of `answers`. */
async function run(words: string, answers?: boolean[], api = offline) {
  const lines: string[] = [];
  const questions: string[] = [];
  const ask = async (question: string) => {
    questions.push(question);
    return answers?.shift() ?? false;
  };
  const code = await harness({
    ...{ args: words.split(" ").filter(Boolean), folder: repo, api },
    log: (line) => lines.push(line),
    ask: answers && ask,
  });
  return { code, text: lines.join("\n"), questions };
}
const FROM = "--from ../catalog";
const add = (more = "--for claude-code") => run(`add review ${more} ${FROM}`);

describe("AC1 installs a bundle", () => {
  it("AC1 writes only the files of the chosen programs, the choice and the lock", async () => {
    expect((await add()).code).toBe(0);
    const own = [".claude/rules/tests.md", SKILL, ".forge/harness.lock", ".forge/harness.yml"];
    expect(all()).toEqual(own);
    expect(read(SKILL)).toBe("one\n");
    expect(read(".forge/harness.yml")).toContain("source: ../catalog");
    expect((await run("add review --for opencode")).text).toContain("OpenCode: No such thing.");
    expect(all()).toEqual([
      ...[".forge/harness.lock", ".forge/harness.yml", ".opencode/rules/tests.md", "opencode.json"],
    ]);
  });

  it("AC1 reads the catalog from GitHub at one commit, and keeps to it", async () => {
    const github = fakeRepo(fakeCatalog());
    const api = createApi({ token: async () => "t", fetch: github.send });
    expect((await run("add review --for claude-code", undefined, api)).code).toBe(0);
    expect(read(".forge/harness.lock")).toContain(`commit: ${github.sha}`);
    expect(read(".forge/harness.yml")).toContain("source: albertocanojaen/forge-harness");
  });

  it("AC1 finds the programs of the repo itself, and shares a file of two bundles", async () => {
    put(repo, { "CLAUDE.md": "x" });
    const { code, text } = await run(`add review build ${FROM}`);
    expect([code, text]).toEqual([0, expect.stringContaining("Found here: Claude Code")]);
    await run("remove review");
    expect(all()).toContain(".claude/rules/tests.md");
    expect(existsSync(join(repo, ".claude/skills"))).toBe(false);
  });
});

it("AC1 gives an MCP server to the bundles that offer it", async () => {
  expect((await run(`add review build --for claude-code --with docs ${FROM}`)).code).toBe(0);
  expect(read(".forge/harness.yml")).toMatch(
    /review:\n {4}mcps:\n {6}- docs\n {2}build:\n {4}mcps: \[\]/,
  );
});

describe("AC2 a JSON file of the project", () => {
  const MINE =
    '{\n    "mcpServers": {\n        "mine": { "type": "http" }\n    },\n    "other": 1\n}\n';
  it("AC2 keeps all that was there, on the way in and out", async () => {
    put(repo, { ".mcp.json": MINE });
    const { text } = await add("--for claude-code --with docs");
    expect(text).toContain("Set DOCS_TOKEN on your computer");
    expect(Object.keys(JSON.parse(read(".mcp.json")).mcpServers)).toEqual(["mine", "docs"]);
    expect(read(".mcp.json")).toContain('\n    "other": 1');
    await run("remove review");
    expect(JSON.parse(read(".mcp.json"))).toEqual(JSON.parse(MINE));
    expect(all()).toEqual([".mcp.json"]);
  });
  it("AC2 changes nothing when the file is not plain JSON", async () => {
    put(repo, { ".mcp.json": "{ // mine\n}" });
    const { code, text } = await add("--for claude-code --with docs");
    expect([code, text]).toEqual([1, expect.stringContaining("Remove its comments")]);
    expect(all()).toEqual([".mcp.json"]);
  });
});

describe("AC3 a file that a person changed", () => {
  beforeEach(async () => {
    await add();
    put(repo, { [SKILL]: "mine\n" });
    put(join(root, "catalog"), fakeCatalog({ skill: "two\n", version: "2.0.0" }));
  });
  it("AC3 is shown and stays, until the harness has another text", async () => {
    const { questions, text } = await run("update", [false]);
    expect(questions).toEqual([`Replace ${SKILL}?`]);
    expect(text).toContain("-mine\n+two");
    expect(read(SKILL)).toBe("mine\n");
    // The person has decided, so the same text is not a question again.
    expect((await run("sync", [])).questions).toEqual([]);
    expect((await run("check")).code).toBe(0);
    put(join(root, "catalog"), fakeCatalog({ skill: "three\n" }));
    expect((await run("update", [true])).questions).toHaveLength(1);
    expect(read(SKILL)).toBe("three\n");
  });
  it("AC3 stops everything when nobody can answer", async () => {
    const before = read(".forge/harness.lock");
    expect(await run("update")).toMatchObject({ code: 1, text: expect.stringContaining("--keep") });
    expect(read(".forge/harness.lock")).toBe(before);
    expect((await run("update --replace")).code).toBe(0);
    expect(read(SKILL)).toBe("two\n");
  });
  it("AC3 is not removed with its bundle", async () => {
    expect((await run("remove review")).text).toContain(
      `Not removed, because it was changed: ${SKILL}`,
    );
    expect(all()).toEqual([SKILL]);
  });
  it("AC3 also counts for a file that was there before the harness", async () => {
    rmSync(join(repo, ".forge"), { recursive: true });
    expect((await run(`add review --for claude-code ${FROM}`, [false])).questions).toHaveLength(1);
    expect(read(SKILL)).toBe("mine\n");
  });
});

it("AC4 an update replaces what Forge wrote, and removes what the bundle has no more", async () => {
  const extra = [{ path: ".claude/agents/old.md", content: "old\n" }];
  put(join(root, "catalog"), fakeCatalog({ extra }));
  await add();
  // Git on Windows can change the line ends.
  put(repo, { [SKILL]: "one\r\n" });
  put(join(root, "catalog"), fakeCatalog({ skill: "two\n" }));
  const { text } = await run("update");
  expect(text).toContain("Removed: .claude/agents/old.md");
  expect(read(SKILL)).toBe("two\n");
  expect(existsSync(join(repo, ".claude/agents"))).toBe(false);
  expect((await run("update")).text).toContain("Nothing to change");
});

it("AC5 check needs no network, and names what is missing, changed or not made yet", async () => {
  await add("--for claude-code --with docs");
  rmSync(join(root, "catalog"), { recursive: true });
  expect((await run("check")).code).toBe(0);
  put(repo, { [SKILL]: "mine\n" });
  rmSync(join(repo, ".mcp.json"));
  put(repo, {
    ".forge/harness.yml": read(".forge/harness.yml").replace("claude-code", "opencode"),
  });
  const { code, text } = await run("check");
  expect(code).toBe(1);
  expect(text).toContain(`${SKILL} was changed by hand`);
  expect(text).toContain(".mcp.json: mcpServers.docs is missing");
  expect(text).toContain("the files are not made yet");
});

describe("AC6 a catalog that is not right writes nothing", () => {
  it.each([
    ".github/workflows/x.yml",
    ".claude/settings.json",
    ".claude/skills/../../x",
    "/etc/x",
    "src/x.ts",
  ])("AC6 refuses %s", async (path) => {
    put(join(root, "catalog"), fakeCatalog({ extra: [{ path, content: "x" }] }));
    expect(await add()).toMatchObject({
      code: 1,
      text: expect.stringContaining("does not write at"),
    });
    expect(all()).toEqual([]);
  });
  it("AC6 refuses a file that is not the one of the index", async () => {
    const files = Object.entries(fakeCatalog()).map(([path, text]) => [
      path,
      text === "one\n" ? "bad" : text,
    ]);
    put(join(root, "catalog"), Object.fromEntries(files));
    expect(await add()).toMatchObject({
      code: 1,
      text: expect.stringContaining("nothing was changed"),
    });
    expect(all()).toEqual([]);
  });
  it("AC6 does not write through a link", async () => {
    symlinkSync(root, join(repo, ".claude"));
    expect((await add()).code).toBe(1);
    expect(existsSync(join(root, "skills"))).toBe(false);
  });
});

describe("AC7 without a command", () => {
  it("AC7 asks for the programs, the bundles and their servers", async () => {
    put(repo, { "CLAUDE.md": "x" });
    const { code, questions } = await run(FROM, [true, false, false, false, true, true, false]);
    expect(code).toBe(0);
    expect(questions).toEqual([
      "  Claude Code (found here)?",
      "  GitHub Copilot in an editor?",
      "  Copilot CLI?",
      "  OpenCode?",
      "  Review: Review a change?",
      "    With the MCP server docs: Documents?",
      "  Build: Build a story?",
    ]);
    expect(read(".mcp.json")).toContain("docs");
  });
  it("AC7 says what to do when a word is wrong or nobody can answer", async () => {
    for (const [words, message] of [
      ["", "Nobody can answer here"],
      ["install", 'no command "install"'],
      ["add", "Say which bundle"],
      [`add reviews --for opencode ${FROM}`, 'no bundle "reviews". It has: review, build'],
      [`add review --for vim ${FROM}`, "you can use: claude-code"],
      [`add review ${FROM}`, "Say for which programs"],
      [`add review --for claude-code --with x ${FROM}`, 'no optional MCP server "x". It has: docs'],
      ["update", 'Add one with "forge harness"'],
      [`list --from ${root}`, "is not a harness"],
    ] as const) {
      expect([words, await run(words)]).toEqual([
        words,
        expect.objectContaining({ code: 1, text: expect.stringContaining(message) }),
      ]);
    }
    expect(all()).toEqual([]);
  });
  it("AC7 list shows what the repo has", async () => {
    await add();
    expect((await run("list")).text).toMatch(/\* review .*\n {2}build/);
  });
});

describe("the levels of #233", () => {
  const AGENT = ".claude/agents/reader.md";
  const withLevels = () => put(join(root, "catalog"), fakeCatalog({ levels: true }));

  it("AC1 installs the files of the level, and keeps the choice", async () => {
    withLevels();
    expect((await add("--for claude-code --level economy")).code).toBe(0);
    expect(read(AGENT)).toBe("model: small\n");
    expect(read(".forge/harness.yml")).toContain("level: economy");
    // Another command and a change by hand keep to it.
    await run("add build");
    expect(read(AGENT)).toBe("model: small\n");
    put(repo, { ".forge/harness.yml": read(".forge/harness.yml").replace("economy", "thorough") });
    expect((await run("check")).text).toContain("was changed, but the files are not made yet");
    expect((await run("sync")).code).toBe(0);
    expect(read(AGENT)).toBe("model: big\n");
    expect((await run("check")).code).toBe(0);
    // The catalog has nothing special for this one.
    await run("sync --level balanced");
    expect(read(AGENT)).toBe("model: middle\n");
  });

  it("AC1 asks for the level only when the catalog has them", async () => {
    const answers = () => [true, false, false, false];
    const about = ({ questions }: { questions: string[] }) =>
      questions.filter((one) => /Economy|Balanced|Thorough/.test(one));
    expect(about(await run(`--for claude-code ${FROM}`, answers()))).toEqual([]);
    withLevels();
    const all = await run(`--for claude-code ${FROM}`, [...answers().slice(0, 3), false, true]);
    expect(about(all)).toHaveLength(2);
    expect(read(".forge/harness.yml")).toContain("level: balanced");
  });

  it("AC2 needs no level, and says it when the catalog has none", async () => {
    await add();
    const lock = read(".forge/harness.lock");
    const choice = read(".forge/harness.yml");
    expect(choice).not.toContain("level");
    const { code, text } = await run("sync --level economy");
    expect([code, text]).toEqual([1, expect.stringContaining("has no levels")]);
    expect([read(".forge/harness.lock"), read(".forge/harness.yml")]).toEqual([lock, choice]);
    expect((await run("sync --level cheap")).text).toContain("economy, balanced, thorough");
    withLevels();
    await run("sync");
    expect(read(AGENT)).toBe("model: middle\n");
  });

  it("AC3 shows only the files that differ, and asks before it replaces one of a person", async () => {
    withLevels();
    await add();
    const before = all().map(read);
    const look = await run("sync --level thorough --dry-run");
    expect(look.text).toBe(
      `Changes: ${AGENT}\n\n${"-model: middle\n+model: big\n "}\n\n\nNothing was changed.`,
    );
    expect(all().map(read)).toEqual(before);
    put(repo, { [AGENT]: "mine\n" });
    expect((await run("sync --level thorough --dry-run")).text).toContain(`asks you: ${AGENT}`);
    expect((await run("sync --level thorough")).text).toContain("Nothing was changed");
    expect(read(AGENT)).toBe("mine\n");
    expect((await run("sync --level thorough", [false])).questions).toEqual([`Replace ${AGENT}?`]);
    expect(read(AGENT)).toBe("mine\n");
  });
});
