import { expect, it } from "vitest";
import { watchForCrash } from "./crash.js";

const REAL = "#\n# Fatal error in , line 0\n# Check failed: jit_page.has_value().\n#\n#\n";

function crashed(...parts: string[]) {
  const watch = watchForCrash();
  for (const part of parts) watch.read(part);
  return watch.crashed();
}

it("sees a crash of Node, also in parts, with the name of a package and before a long output", () => {
  expect(crashed(REAL)).toBe(true);
  expect(crashed(...REAL)).toBe(true);
  expect(crashed(REAL.replace(/^/gm, "@app/api:test: "))).toBe(true);
  expect(crashed(REAL, "x".repeat(100_000))).toBe(true);
});

it.each([
  "",
  "AssertionError: Check failed: the total is wrong",
  "# Fatal error in the shop\n# the cart is empty",
  "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
])("takes nothing else for a crash: %j", (text) => {
  expect(crashed(text)).toBe(false);
});
