import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const app = join(root, "examples/demo-app");

describe("the example stories", () => {
  const read = (name: string) => readFileSync(join(app, "stories", name), "utf8");
  const template = readFileSync(join(root, ".github/ISSUE_TEMPLATE/story.md"), "utf8");
  const headings = (text: string) => text.match(/^## .+$/gm);

  it("AC3 are an easy one, one that needs a new test and one for a protected path", () => {
    expect(readdirSync(join(app, "stories")).sort()).toEqual([
      "easy.md",
      "new-test.md",
      "protected-path.md",
    ]);
    expect(read("protected-path.md")).toMatch(/^- AC1: .*`\.github\/workflows\//m);
  });

  it.each(["easy.md", "new-test.md", "protected-path.md"])(
    "AC3 %s has the sections of the story template and numbered criteria",
    (name) => {
      expect(headings(read(name))).toEqual(headings(template));
      expect(read(name)).toMatch(/^- AC1: Given .+, when .+, then .+$/m);
    },
  );
});
