import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { linesOf } from "./diff.js";

it("AC2 of #340 gives each line its kind and its numbers", () => {
  const diff =
    "@@ -4,3 +4,3 @@ function x\n a\n-b\n+--c\n+++d\n e\n\\ No newline at end of file\n@@ -20 +21 @@\n-z";
  expect(linesOf(diff)).toEqual([
    { kind: "place", text: "@@ -4,3 +4,3 @@ function x" },
    { kind: "same", text: "a", before: 4, after: 4 },
    { kind: "removed", text: "b", before: 5 },
    { kind: "added", text: "--c", after: 5 },
    { kind: "added", text: "++d", after: 6 },
    { kind: "same", text: "e", before: 6, after: 7 },
    { kind: "place", text: "\\ No newline at end of file" },
    { kind: "place", text: "@@ -20 +21 @@" },
    { kind: "removed", text: "z", before: 20 },
  ]);
});

it("AC2 of #340 has no numbers when the change does not say where it is", () => {
  expect(linesOf(" a\n-b\n+c\n")).toEqual([
    { kind: "same", text: "a" },
    { kind: "removed", text: "b" },
    { kind: "added", text: "c" },
  ]);
});

it("AC2 of #340 keeps enough contrast on green and red lines in both themes", () => {
  const css = readFileSync("design/forge-ui-kit/tokens.css", "utf8");
  const values = (name: string) =>
    [...css.matchAll(new RegExp(`--${name}: #(\\w{6});`, "g"))].map((match) => match[1] ?? "");
  const light = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
      const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const [front, back] of [
    ...[
      ["ink", "good-soft"],
      ["quiet", "good-soft"],
      ["good", "good-soft"],
      ["good", "bg"],
    ],
    ...[
      ["ink", "bad-soft"],
      ["quiet", "bad-soft"],
      ["bad", "bad-soft"],
    ],
  ] as [string, string][]) {
    const backs = values(back);
    expect(new Set(backs).size).toBe(2);
    values(front).forEach((hex, i) => {
      const [low = 0, high = 0] = [light(hex), light(backs[i] ?? "")].sort((a, b) => a - b);
      const contrast = (high + 0.05) / (low + 0.05);
      expect(contrast, `${front} on ${back}`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
