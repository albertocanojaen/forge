import { expect, it } from "vitest";
import { KIT_CSS } from "../core/design-kit.fake.js";
import { createApi } from "./api.js";
import { readDesign } from "./design.js";
import { fakeRepo } from "./repo.fake.js";

const read = (files: Record<string, string>) =>
  readDesign(createApi({ token: async () => "t", fetch: fakeRepo(files).send }), "o/shop");

it("AC1 of #448 reads the values and the rules of the repo", async () => {
  const files = { "design/tokens.css": KIT_CSS, "design/DESIGN.md": "# Design\n" };
  const { kit, rules, base } = await read(files);
  expect(kit?.colors.background).toEqual({ light: "#ffffff", dark: "#141414" });
  expect([rules, base.branch]).toEqual(["# Design\n", "main"]);
});

it("AC2 of #448 says when a repo has no design", async () => {
  expect(await read({ "README.md": "# Shop\n" })).toEqual({ base: expect.anything() });
});
