import { expect, it } from "vitest";
import { BUILT_IN_PROTECTED_PATHS } from "./config.js";
import { findBadNames, findProblems, type Link } from "./protected-paths.js";

const patterns = [...BUILT_IN_PROTECTED_PATHS, "infra/**", "*.pem", "app/*/secret?.ts"];

function problems(path: string, { mode = "100644", links = [] as Link[], files = [path] } = {}) {
  return findProblems({ changes: [{ path, mode }], links, files, patterns }).map((p) => p.path);
}

it.each([
  ".github/workflows/ci.yml",
  ".github",
  ".GitHub/x",
  "claude.md",
  "packages/a/AGENTS.md",
  "infra/.hidden",
  "infra/new\nline",
  "keys/a.pem",
  "app/one/secret1.ts",
])("AC2 finds the protected path %j", (path) => {
  expect(problems(path)).toEqual([path]);
});

it.each(["src/a.ts", "github/x", "src/infra/x", "infrared", "apem", "app/one/two/secret1.ts"])(
  "AC1 allows %s",
  (path) => expect(problems(path)).toEqual([]),
);

it.each([
  ["the target of a protected link", "docs/rules.md", [["CLAUDE.md", "docs/rules.md"]]],
  ["a target with dots", "rules.md", [["CLAUDE.md", "docs/../rules.md"]]],
  ["a file in a linked folder", "shared/s/a.md", [[".claude/skills", "../shared/s"]]],
  [
    "a chain of links",
    "real.md",
    [
      ["CLAUDE.md", "a"],
      ["a", "real.md"],
    ],
  ],
  [
    "a link in the middle",
    "real/x.md",
    [
      ["CLAUDE.md", "docs/x.md"],
      ["docs", "real"],
    ],
  ],
  ["a parent of the target", "docs", [["CLAUDE.md", "docs/x.md"]]],
  ["a folder before dots", "docs", [["CLAUDE.md", "docs/../rules.md"]]],
  [
    "dots after a link",
    "sub/r.md",
    [
      ["CLAUDE.md", "docs/../r.md"],
      ["docs", "sub/other"],
    ],
  ],
  [
    "a link used twice",
    "rules.md",
    [
      ["CLAUDE.md", "loop/loop/rules.md"],
      ["loop", "."],
    ],
  ],
])("AC2 finds %s", (_name, path, links) => {
  const all = links.map(([path = "", target = ""]) => ({ path, target }));
  expect(problems(path, { links: all })).toEqual([path]);
});

it.each([
  ["a protected folder", ".github"],
  ["a protected file", "./AGENTS.md"],
  ["the whole repo", "."],
  ["a protected path through another link", "other/workflows"],
  ["a place outside the repo", "../x"],
  ["an absolute path", "/etc/passwd"],
  ["itself", "link"],
])("AC2 refuses a new link to %s", (_name, target) => {
  const links = [
    { path: "link", target },
    { path: "other", target: ".github" },
  ];
  expect(problems("link", { mode: "120000", links, files: ["link", "AGENTS.md"] })).toEqual([
    "link",
  ]);
});

it("AC1 allows a link to a normal file", () => {
  const links = [{ path: "docs/link", target: "../src/a.ts" }];
  expect(problems("docs/link", { mode: "120000", links })).toEqual([]);
});

it("AC2 refuses a submodule", () => {
  expect(problems("lib", { mode: "160000" })).toEqual(["lib"]);
});

it.each(["a/../.github/x", "/etc/x", "./a", "a//b", "a/.GIT/config"])(
  "AC2 finds the bad name %s",
  (path) =>
    expect(findBadNames([path, "src/ok..ts"], [], patterns).map((p) => p.path)).toEqual([path]),
);
