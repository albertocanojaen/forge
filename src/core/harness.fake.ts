import { createHash } from "node:crypto";
import { stringify } from "yaml";

type Files = { path: string; content: string; merge?: true }[];
const mcp = (name: string) => JSON.stringify({ mcpServers: { [name]: { type: "http" } } });
const OPENCODE = JSON.stringify({ instructions: [".opencode/rules/tests.md"] });

/** The files of a small catalog. `skill` is a text that a new version can change. */
export function fakeCatalog({
  skill = "one\n",
  version = "1.0.0",
  extra = [] as Files,
  levels = false,
  /** Those that the bundle "build" is for. */
  packages = [] as string[],
  /** More bundles, each with an agent of the same name. */
  steps = [] as string[],
} = {}) {
  const files: Record<string, string> = {};
  const save = (all: Files) =>
    all.map(({ path, content, merge }) => {
      const source = `${createHash("sha1")
        .update(path + content)
        .digest("hex")}.txt`;
      files[`built/${source}`] = content;
      const sha256 = createHash("sha256").update(content).digest("hex");
      return { path, source, sha256, ...(merge && { merge }) };
    });
  const agent = (model: string) => [
    { path: ".claude/agents/reader.md", content: `model: ${model}\n` },
  ];
  const claude = (own: Files) => ({
    files: save([{ path: ".claude/rules/tests.md", content: "Test it.\n" }, ...own]),
    optional: [
      { id: "docs", files: save([{ path: ".mcp.json", content: mcp("docs"), merge: true }]) },
    ],
    notes: [],
  });
  const opencode = {
    files: save([
      { path: ".opencode/rules/tests.md", content: "Test it.\n" },
      { path: "opencode.json", content: OPENCODE, merge: true },
    ]),
    optional: [],
    notes: ["No such thing."],
  };
  const mcps = [{ id: "docs", description: "Documents", variables: ["DOCS_TOKEN"] }];
  const index = {
    format: 1,
    version,
    bundles: [
      {
        ...{ id: "review", step: "Review", description: "Review a change", conflicts: [], mcps },
        environments: {
          "claude-code": {
            ...claude([
              { path: ".claude/skills/review/SKILL.md", content: skill },
              ...(levels ? agent("middle") : []),
              ...extra,
            ]),
            ...(levels && {
              levels: { economy: save(agent("small")), thorough: save(agent("big")) },
              agents: [
                {
                  id: "reader",
                  levels: {
                    economy: { model: "small", effort: "low" },
                    balanced: { model: "middle", effort: "medium" },
                    thorough: { model: "big", effort: "high" },
                  },
                },
              ],
            }),
          },
          opencode,
        },
      },
      {
        ...{ id: "build", step: "Build", description: "Build a story", conflicts: [], mcps: [] },
        ...(packages.length > 0 && { packages }),
        environments: { "claude-code": { ...claude([]), optional: [] }, opencode },
      },
      ...steps.map((id) => ({
        ...{ id, step: id, description: `About ${id}`, conflicts: [], mcps: [] },
        environments: {
          "claude-code": { ...claude([]), optional: [], agents: [{ id, levels: {} }] },
        },
      })),
    ],
  };
  files["built/index.yml"] = stringify(index);
  return files;
}
