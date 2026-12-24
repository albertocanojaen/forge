import { expect, it } from "vitest";
import type { Check } from "../../../../src/github/checks.js";
import { ago, headline } from "./headline.js";

const of = (...states: Check["state"][]) => headline(states.map((state) => ({ state })));

it("says first what the person has to do", () => {
  expect(of("missing", "ok").title).toBe("One thing needs a fix");
  expect(of("missing", "missing", "unknown")).toEqual({
    title: "Two things need a fix",
    intro:
      "Until then, Forge cannot do its work in this repo. Forge cannot see one setting, so look at it on GitHub.",
  });
});

it("never says that all is ready when it could not look", () => {
  expect(of("ok", "unknown").title).toBe("Nothing is missing that Forge can see");
  expect(of("ok", "ok").title).toBe("Everything is ready");
});

it.each([
  [0, "just now"],
  [1, "1 minute ago"],
  [59, "59 minutes ago"],
  [60, "1 hour ago"],
  [150, "2 hours ago"],
])("says how long ago the checks ran: %i minutes", (minutes, text) => {
  expect(ago(new Date(0), new Date(minutes * 60_000))).toBe(text);
});
