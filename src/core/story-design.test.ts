import { expect, it } from "vitest";
import { KIT_CSS } from "./design-kit.fake.js";
import { designFor, MAX_DESIGN_RULES } from "./story-design.js";

const story = (text: string) => ({
  title: "Show the total",
  story: "",
  criteria: [{ id: "AC1", text }],
});
const SCREEN = story("Given a cart, when I open the page, then I see the total.");
const from = (files: Record<string, string>) => (path: string) => files[path];
const kit = { "design/tokens.css": KIT_CSS, "design/DESIGN.md": "- One main button.\n" };

it("AC1 of #450 gives the names, the values and the rules to a story with a screen", () => {
  const design = designFor(SCREEN, from(kit));
  expect(design?.values).toMatchObject({
    "--color-main": "light-dark(#1f5a45, #8fd3b6)",
    "--spacing": "0.25rem",
  });
  expect(Object.keys(design?.values ?? {})).toHaveLength(20);
  expect(design).toMatchObject({ rules: "- One main button." });
  expect(design).not.toHaveProperty("cut");
});

it("AC1 of #450 cuts long rules at the end of a line, and says so", () => {
  const long = "- A rule with an end.\n".repeat(1_000);
  const design = designFor(SCREEN, from({ ...kit, "design/DESIGN.md": long }));
  expect(design?.rules?.length).toBeLessThanOrEqual(MAX_DESIGN_RULES);
  expect(design?.rules).toMatch(/with an end\.$/);
  expect(design?.cut).toBe(true);
  const one = designFor(SCREEN, from({ ...kit, "design/DESIGN.md": "x".repeat(9_000) }));
  expect(one).toMatchObject({ rules: "", cut: true });
});

it.each([
  ["Cuando pulso el botón, se guarda.", true],
  ["When I click it, then it is saved.", true],
  ["Given a webhook, then the order is paid.", false],
  ["Given two packages in a homepage.json, then both are read.", false],
])("AC2 of #450 knows from the words if a story has a screen: %s", (text, isScreen) => {
  expect(designFor(story(text), from(kit)) !== undefined).toBe(isScreen);
});

it("AC1 of #450 gives nothing in a repo without a design", () => {
  expect(designFor(SCREEN, from({ "design/DESIGN.md": "- A rule." }))).toBeUndefined();
  expect(designFor(SCREEN, from({ "design/tokens.css": "body {}" }))).toBeUndefined();
});
