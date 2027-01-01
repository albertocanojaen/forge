import { describe, expect, it } from "vitest";
import { KIT_CSS } from "./design-kit.fake.js";
import { editKit, parseKit } from "./design-kit.js";

describe("parseKit", () => {
  it("AC1 of #448 reads the file that the harness writes", () => {
    const { colors, values, problems } = parseKit(KIT_CSS);
    expect(problems).toEqual([]);
    expect(colors.main).toEqual({ light: "#1f5a45", dark: "#8fd3b6" });
    expect(Object.keys(colors)).toHaveLength(10);
    expect(values).toMatchObject({ "font-code": "ui-monospace, monospace", spacing: "0.25rem" });
    expect(Object.keys(values)).toHaveLength(10);
  });

  it("AC1 of #448 takes one color for light and dark, and nothing from a comment", () => {
    const css = KIT_CSS.replace("light-dark(#1f5a45, #8fd3b6)", "#123456");
    const { colors, problems } = parseKit(`/* --color-main: red; */\n${css}/* --spacing: 9px;`);
    expect(colors.main).toEqual({ light: "#123456", dark: "#123456" });
    expect(problems).toEqual([]);
  });

  it("AC3 of #448 names what is missing, wrong or there twice, and keeps the rest", () => {
    const css = KIT_CSS.replace(/ {2}--spacing.*\n/, "")
      .replace("--color-bad: light-dark(#a8201a, #f0948d)", "--color-bad: var(--red)")
      .concat(".dark { --color-main: #ffffff; }");
    const { colors, values, problems } = parseKit(css);
    expect(problems).toEqual([
      "`--color-main` is there 2 times. This is the first one.",
      expect.stringMatching(/^`--color-bad` has a value that Forge cannot show/),
      "`--spacing` is missing.",
    ]);
    expect(colors.main?.light).toBe("#1f5a45");
    expect([Object.keys(colors).length, Object.keys(values).length]).toEqual([9, 9]);
    expect(parseKit("").problems).toHaveLength(20);
  });

  it.each([
    ["font-text", "url(https://evil.example/x)"],
    ["font-text", "x\\3b color: red"],
    ["spacing", "calc(1px * 9999)"],
    ["color-main", "url(//evil.example)"],
    ["color-main", "light-dark(#111111, url(x))"],
  ])("AC4 of #448 does not take %s: %s", (name, value) => {
    const css = KIT_CSS.replace(new RegExp(`--${name}: [^;]*;`), () => `--${name}: ${value};`);
    const { colors, values, problems } = parseKit(css);
    expect(problems).toHaveLength(1);
    expect(JSON.stringify([colors, values, problems])).not.toContain(value);
  });

  it("AC4 of #448 is fast with a long file that is not CSS", () => {
    const start = performance.now();
    for (const part of ["/*", "--a", "--color-main:", "--color-main ", "{"]) {
      parseKit(part.repeat(20_000));
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("editKit", () => {
  it("AC3 of #449 changes only those values, and keeps comments and other lines", () => {
    const css = KIT_CSS.replace("--spacing: 0.25rem;", "--spacing: /* small */ 0.25rem /* ! */;")
      .replace(":root {", "/* --color-main: red; */\n:root {\n  --our-own: 3px;")
      .concat(".note { color: var(--color-main); }\n");
    const edited = editKit(css, { spacing: "5px", "color-main": "light-dark(#000000, #ffffff)" });
    expect(edited).toBe(
      css
        .replace("light-dark(#1f5a45, #8fd3b6)", "light-dark(#000000, #ffffff)")
        .replace("0.25rem", "5px"),
    );
  });

  it("AC3 of #449 adds a value that was missing at the end", () => {
    const css = KIT_CSS.replace(/ {2}--spacing.*\n/, "");
    const edited = editKit(css, { spacing: "4px" });
    expect(edited).toBe(`${css}\n:root {\n  --spacing: 4px;\n}\n`);
    expect(parseKit(edited).problems).toEqual([]);
  });

  it.each([
    [{ spacing: "4px; } body { display: none" }, "cannot save this value of `--spacing`"],
    [{ "color-main": "red" }, "Write it as `light-dark("],
    [{ "our-own": "4px" }, "does not know the value `--our-own`"],
  ])("AC3 of #449 refuses %o", (changes, text) => {
    expect(() => editKit(KIT_CSS, changes)).toThrow(text);
  });
});
