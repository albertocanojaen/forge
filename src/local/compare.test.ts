import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canRun, createProject } from "./local.fake.js";

const testsWith = (name: string) =>
  `require("node:fs").writeFileSync("junit.xml", '<testsuite><testcase name="${name}"/></testsuite>');\n`;
/** It proves the criterion only when it got a brief, and says what it cost. */
const AGENT = `
const fs = require("node:fs");
const has = fs.readFileSync(0, "utf8").includes("<repo-data>\\n{");
fs.writeFileSync("cart.ts", "export const cart = 2;");
if (has) fs.writeFileSync("test.cjs", ${JSON.stringify(testsWith("AC1 shows the cart"))});
console.log(JSON.stringify({
  type: "result", subtype: "success", is_error: false, result: "Done.",
  total_cost_usd: has ? 0.1 : 0.2,
  modelUsage: { m: { inputTokens: has ? 1000 : 3000, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
}));`;

let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject({
    "forge.yml":
      "agent: { max_usd: 0.5 }\napp: { install: 'true', test: node test.cjs, junit: junit.xml }\n",
    "test.cjs": testsWith("starts"),
    "cart.ts": "export const cart = 1;",
    "other.ts": "export const other = 1;",
  });
  writeFileSync(
    join(project.root, "cart.md"),
    "# Show the cart\n\n## Acceptance criteria\n\n- AC1: The cart is there.\n",
  );
  plan();
});
afterEach(() => project.remove());

const plan = (commit = project.baseSha, more = "") =>
  writeFileSync(
    join(project.root, "plan.yml"),
    `times: 1\n${more}stories:\n  - { commit: "${commit}", file: cart.md, needs: [cart.ts, other.ts] }\n`,
  );
const compare = (change = {}) => project.forge(["compare", "../plan.yml"], AGENT, change);
const left = () => readdirSync(project.data).filter((name) => /^(compare-|journal)/.test(name));

describe.skipIf(!canRun)("forge local compare", () => {
  it("AC1 AC3 AC4 of #439 runs both sides the same, and shows what each one proved and cost", async () => {
    const { code, text, asked } = await compare();
    expect(asked).toEqual(["Start these runs?"]);
    expect(text).toContain("1/2  Show the cart, with the brief: 1 of 1 proven, $0.100");
    expect(text).toContain("2/2  Show the cart, without it: 0 of 1 proven, $0.200");
    const [, end = ""] = text.split("After 2 runs:");
    const sides = [
      "  with the brief: 1 of 1 proven, $0.100, 1,000 tokens in and 10 out",
      "  without it: 0 of 1 proven, $0.200, 3,000 tokens in and 10 out",
    ];
    expect(end.trim().split("\n")).toEqual([
      sides[0]?.trim(),
      sides[1],
      "",
      '"Show the cart" needs files that the brief does not name: other.ts',
      ...sides,
    ]);
    expect(code).toBe(0);
    // It is no part of the runs of this computer, and the repo of the person is as before.
    expect(left()).toEqual([]);
    expect(project.git("status", "--porcelain")).toBe("");
    expect(project.git("branch", "--list")).toBe("* main");
  }, 60_000);

  it("AC2 of #439 says the largest cost first, and starts nothing without a yes", async () => {
    for (const ask of [async () => false, undefined]) {
      const { code, text } = await compare({ ask });
      expect(text).toContain("2 runs of an agent. Stories: 1. Each one runs 1× with the brief");
      expect(text).toContain("The largest cost is $1.00.");
      expect(text).toContain("Nothing started");
      expect(text).not.toContain("1/2");
      expect(code).toBe(1);
      expect(left()).toEqual([]);
    }
  });

  it("AC1 AC2 of #439 takes another agent for both sides, and counts with its limit", async () => {
    plan(project.baseSha, "agent: { model: claude-haiku-5-5, max_usd: 0.1 }\n");
    const ask = async () => false;
    const { text } = await compare({ ask });
    expect(text).toContain("Model: claude-haiku-5-5. The largest cost is $0.20.");
    plan(project.baseSha, "agent: { max_usd: many }\n");
    expect((await compare({ ask })).text).toContain("max_usd");
    expect(left()).toEqual([]);
  });

  it("AC1 of #439 says what is wrong with the list before it asks", async () => {
    plan("0".repeat(40));
    const { code, text, asked } = await compare();
    expect(text).toContain("This repo has no commit 000");
    writeFileSync(join(project.root, "plan.yml"), "stories: []\n");
    expect((await compare()).text).toContain("plan.yml is not right. stories:");
    expect([code, asked, left()]).toEqual([1, [], []]);
  });
});
