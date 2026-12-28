import { expect, it } from "vitest";
import { KIND_LABELS, kindOf } from "./kind.js";

it.each([
  [["bug"], "bug"],
  [["Type: Bug"], "bug"],
  [["kind:refactor"], "refactor"],
  [["type/docs"], "docs"],
  [["enhancement"], "feature"],
  [["agent", "documentation"], "docs"],
])("AC1 of #212 the labels %j say %s", (labels, kind) => {
  expect(kindOf({ title: "x", labels })).toBe(kind);
});

it("AC1 of #212 the label wins over the title", () => {
  expect(kindOf({ title: "fix: the total", labels: ["kind:refactor"] })).toBe("refactor");
});

it.each([
  ["fix(cart)!: count the total", "bug"],
  ["feat: show the total", "feature"],
  ["Fix the total of the cart", "bug"],
  ["M4 · Refactor the cart", "refactor"],
  ["Document the cart", "docs"],
])("AC2 of #212 without such a label, the title %j says %s", (title, kind) => {
  expect(kindOf({ title, labels: ["agent", "forge:ready"] })).toBe(kind);
});

it.each([
  ["Show the total", []],
  ["Fixed costs in the report", []],
  ["Add a fix: button", []],
  ["Show the total", ["debug", "kind:", "kind:other", "not a bug", "constructor", "security"]],
])("AC2 of #212 nothing is guessed from the title %j and the labels %j", (title, labels) => {
  expect(kindOf({ title, labels })).toBe("unknown");
});

it("AC3 of #212 with labels for two kinds, the order of the labels does not matter", () => {
  const labels = ["kind:docs", "enhancement", "bug"];
  expect(kindOf({ title: "x", labels })).toBe("bug");
  expect(kindOf({ title: "x", labels: labels.toReversed() })).toBe("bug");
});

it("AC1 of #244 understands each label that it gives to a kind", () => {
  for (const [kind, label] of Object.entries(KIND_LABELS))
    expect(kindOf({ title: "Something", labels: [label] })).toBe(kind);
});
