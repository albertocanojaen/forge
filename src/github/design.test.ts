import { expect, it } from "vitest";
import { KIT_CSS } from "../core/design-kit.fake.js";
import { createApi } from "./api.js";
import { openDesign, readDesign } from "./design.js";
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

it("AC3 AC4 of #449 opens a pull request with one file, and not when it changed meanwhile", async () => {
  const files = { "design/tokens.css": KIT_CSS };
  const { send, writes } = fakeRepo(files);
  const api = createApi({ token: async () => "t", fetch: send });
  const digest = (await readDesign(api, "o/shop")).kit?.digest ?? "";
  const changes = { "radius-card": "0px" };
  expect((await openDesign(api, "o/shop", { digest, changes })).number).toBe(9);
  expect(writes.find(({ path }) => path === "git/trees")?.body.tree).toEqual([
    {
      ...{ path: "design/tokens.css", mode: "100644", type: "blob" },
      content: KIT_CSS.replace("--radius-card: 8px", "--radius-card: 0px"),
    },
  ]);
  expect(writes.find(({ path }) => path === "pulls")?.body.body).toContain("`--radius-card`: 0px");

  writes.length = 0;
  files["design/tokens.css"] += "/* new */\n";
  await expect(openDesign(api, "o/shop", { digest, changes })).rejects.toThrow("nothing is saved");
  expect(writes).toEqual([]);
});
