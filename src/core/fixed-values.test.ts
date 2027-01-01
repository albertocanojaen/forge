import { expect, it } from "vitest";
import { KIT_CSS } from "./design-kit.fake.js";
import { parseKit } from "./design-kit.js";
import { fixedValuesIn } from "./fixed-values.js";

const kit = parseKit(KIT_CSS);
const change = (file: string, ...lines: string[]) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${lines.join("\n")}\n`;
const valuesIn = (file: string, ...lines: string[]) =>
  fixedValuesIn(change(file, ...lines), kit).map(({ value }) => value);

it("AC3 of #450 finds colors and fonts that are not in the design", () => {
  const css = [
    "+  color: #ABCDEF;",
    "+  border: 1px solid #abc;",
    "+  background: linear-gradient(rgb(1, 2, 3), hsl(10 20% 30% / 50%));",
    '+  font-family: "Comic Sans MS", cursive;',
  ];
  expect(valuesIn("src/a.css", ...css)).toEqual([
    ...["#ABCDEF", "#abc", "rgb(1, 2, 3)", '"Comic Sans MS", cursive'],
  ]);
  const tsx = [
    '+<p className="text-[#123456] p-2" style={{ color: "#fed", fontFamily: "Papyrus" }}>',
  ];
  expect(valuesIn("src/a.tsx", ...tsx)).toEqual(["#123456", "#fed", "Papyrus"]);
});

it("AC3 of #450 leaves alone what is no fixed value of a screen", () => {
  const fine = [
    "-  color: #abcdef;",
    "   color: #abcdef;",
    "+  color: var(--color-main);",
    "+  color: #1F5A45; background: #fff;",
    "+  font-family: var(--font-text);",
    "+  font-family: Inter,system-ui,sans-serif;",
    "+  // See #123 and #456789",
    '+  <a href="#add">Add</a>',
    "+  <p>Order #1042 is paid</p>",
  ];
  expect(valuesIn("src/a.tsx", ...fine)).toEqual([]);
  for (const file of ["src/a.ts", "src/a.test.tsx", "design/preview.html", "e2e/a.css"]) {
    expect(valuesIn(file, "+  color: #abcdef;")).toEqual([]);
  }
});

it("AC3 of #450 names each value once in a file, and no more than 20", () => {
  const two = change("a.css", "+ color: #abcdef;", "+ color: #ABCDEF;");
  expect(fixedValuesIn(two + two.replaceAll("a.css", "b.css"), kit)).toEqual([
    { file: "a.css", value: "#ABCDEF" },
    { file: "b.css", value: "#ABCDEF" },
  ]);
  const many = Array.from({ length: 30 }, (_, i) => `+ color: #0000${i + 10};`);
  expect(valuesIn("a.css", ...many)).toHaveLength(20);
  // A change cannot start a file of its own in the middle.
  const fake = change("a.css", "+diff --git a/x.test.tsx b/x.test.tsx", "+ color: #abcdef;");
  expect(fixedValuesIn(fake, kit)).toEqual([{ file: "a.css", value: "#abcdef" }]);
});

it("AC3 of #450 is fast with a large change", () => {
  const start = performance.now();
  for (const part of ["#", ": ", "font-family:", "rgb(1", '"#abc']) {
    fixedValuesIn(change("a.css", `+${part.repeat(100_000)}`), kit);
  }
  expect(performance.now() - start).toBeLessThan(2_000);
});
