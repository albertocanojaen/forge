import { expect, it } from "vitest";
import { KIT_CSS } from "../../../../src/core/design-kit.fake.js";
import { parseKit } from "../../../../src/core/design-kit.js";
import { contrastOf, hardToRead } from "./contrast.js";

it("AC2 of #449 says which text is hard to read, with its contrast", () => {
  const { colors } = parseKit(KIT_CSS);
  expect(contrastOf("#000000", "#ffffff")).toBeCloseTo(21);
  expect(hardToRead(colors)).toEqual([]);
  // This gray has 4.48 on white.
  expect(hardToRead({ ...colors, quiet: { light: "#777777", dark: "#a9a8a3" } })).toEqual([
    "quiet on background is hard to read in light. Its contrast is 4.4, and it needs 4.5.",
    "quiet on surface is hard to read in light. Its contrast is 4.0, and it needs 4.5.",
  ]);
  expect(hardToRead({ ...colors, quiet: { light: "#77", dark: "" } })).toEqual([]);
});
