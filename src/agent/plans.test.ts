import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createPlans, DRAFT } from "./plans.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-plans-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const open = () => createPlans(join(folder, "plans"));
const put = (path: string, text: string) => {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "forge-plan.yaml"), text);
};

it("AC1 AC3 of #145 keeps the plan that was there, and starts others next to it", () => {
  const old = join(folder, "plans/o/r");
  put(old, "stories: [{}, {}]");
  const plans = open();
  expect(plans.list("O/R")).toEqual([{ id: 1, title: "First plan", done: false, stories: 2 }]);
  expect(plans.add("o/r", " Sprint 2 ")).toBe(2);
  put(plans.folder("o/r", 2), "sprint: { name: Sprint 2, goal: x }\nstories: [{}]");
  expect(plans.folder("o/r", 2).startsWith(`${old}/`)).toBe(false);
  expect(readFileSync(join(old, "forge-plan.yaml"), "utf8")).toBe("stories: [{}, {}]");
  plans.change("o/r", 1, { done: true, title: "Start" });
  // Also after a restart.
  expect(open().list("o/r")).toEqual([
    { id: 2, title: "Sprint 2", done: false, sprint: "Sprint 2", stories: 1 },
    { id: 1, title: "Start", done: true, stories: 2 },
  ]);
  expect(open().add("o/r", "Three")).toBe(3);
});

it("keeps what a draft starts from, until the choice goes back to the agent", () => {
  const plans = createPlans(mkdtempSync(join(tmpdir(), "forge-start-")));
  const start = { template: "product", parts: ["web"] };
  plans.change(DRAFT, 1, { start });
  plans.change(DRAFT, 1, { title: "Shop" });
  expect(plans.startOf(DRAFT, 1)).toEqual(start);
  plans.change(DRAFT, 1, { start: null });
  expect(plans.startOf(DRAFT, 1)).toBeUndefined();
});

it("gives a draft to its new repo, and keeps the other drafts", () => {
  const plans = open();
  put(plans.folder(DRAFT, 1), "stories: [{}]");
  const id = plans.add(DRAFT, "Tea shop");
  put(plans.folder(DRAFT, id), "stories: [{}, {}, {}]");
  plans.adopt(id, "Ann/Tea");
  expect(plans.list("ann/tea")).toEqual([{ id: 1, title: "Tea shop", done: false, stories: 3 }]);
  expect(plans.list(DRAFT)).toMatchObject([{ id: 1, stories: 1 }]);
  // A repo with a plan keeps it.
  plans.adopt(1, "ann/tea");
  expect(existsSync(plans.folder(DRAFT, 1))).toBe(true);
});

it("explains a title or a list that cannot be used", () => {
  const plans = open();
  expect(() => plans.add("o/r", " ")).toThrow("needs a title");
  expect(() => plans.change("o/r", 7, { done: true })).toThrow("no such plan");
  mkdirSync(join(folder, "plans-more/o/r"), { recursive: true });
  writeFileSync(join(folder, "plans-more/o/r/plans.json"), "{");
  expect(() => plans.list("o/r")).toThrow("Forge cannot read");
});
