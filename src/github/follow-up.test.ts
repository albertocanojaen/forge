import { expect, it } from "vitest";
import type { Story } from "../core/stories.js";
import { createApi } from "./api.js";
import { createFollowUps, draftFollowUps } from "./follow-up.js";
import { movedIn } from "./stories.js";

const TEXT = "Given a sold painting, then the cart refuses it.";
const criterion = (id: string, status: "proven" | "failed" | "no_proof", text = TEXT) => ({
  ...{ id, text, status, tests: [], screenshots: [] },
});
const story: Story = {
  ...{ number: 5, title: "Keep the cart", url: "u", kind: "unknown", state: "merged" },
  pull: { number: 17, url: "u", state: "MERGED" },
  proof: {
    criteria: [
      criterion("AC1", "proven"),
      criterion("AC2", "failed"),
      criterion("AC3", "no_proof"),
    ],
    ...{ tests: "1 failed", cost: "unknown", duration: "unknown" },
  },
  ...{ costs: [], records: [] },
};

function setUp(broken = "") {
  const writes: [string, unknown][] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      const path = String(address).replace("https://api.github.com/repos/o/r/", "");
      if (init?.method === "POST") {
        if (broken && path.includes(broken)) return new Response("{}", { status: 403 });
        writes.push([path, JSON.parse(String(init.body))]);
        return Response.json({ number: 20 + writes.length, html_url: "https://x.example/1" });
      }
      const body = `## Acceptance criteria\n\n${[1, 2, 3].map((n) => `- AC${n}: ${TEXT}`).join("\n")}`;
      const state = path === "issues/7" ? "closed" : "open";
      return Response.json({ state, title: "Keep the cart", body });
    },
  });
  return { api, writes };
}

it("AC5 AC6 of #426 creates the story without a label, and says on the pull request where it went", async () => {
  const { api, writes } = setUp();
  const choices = [{ id: "AC2", kind: "broken" as const }];
  expect(await createFollowUps(api, "o/r", story, choices)).toMatchObject([{ number: 21 }]);
  expect(writes).toEqual([
    ["issues", { title: "Correct: Keep the cart", body: expect.stringContaining(TEXT) }],
    ["issues/17/comments", { body: expect.stringContaining("AC2 moved to #21.") }],
  ]);
});

it.each<[string, Parameters<typeof draftFollowUps>[3], Partial<Story>, string]>([
  ["a proven one", [{ id: "AC1", kind: "broken" }], {}, "AC1 is not open"],
  ["one that moved", [{ id: "AC2", kind: "broken" }], { moved: [{ id: "AC2", to: 9 }] }, "#9"],
  ["no number", [{ id: "AC2", kind: "waits" }], {}, "Write the number"],
  ["its own number", [{ id: "AC2", kind: "waits", after: 5 }], {}, "Write the number"],
  ["a closed issue", [{ id: "AC2", kind: "waits", after: 7 }], {}, "#7 is not an open issue"],
  ["no pull request", [{ id: "AC2", kind: "broken" }], { pull: undefined }, "no pull request"],
  [
    "the same one twice",
    [
      { id: "AC2", kind: "broken" },
      { id: "AC2", kind: "untested" },
    ],
    {},
    "twice",
  ],
])("AC5 AC6 of #426 creates nothing with %s", async (_, choices, change, reason) => {
  const { api, writes } = setUp();
  await expect(createFollowUps(api, "o/r", { ...story, ...change }, choices)).rejects.toThrow(
    reason,
  );
  expect(writes).toEqual([]);
});

it("AC5 of #426 creates nothing when the criterion changed after its proof", async () => {
  const { api } = setUp();
  const of = (text: string) => {
    const criteria = [criterion("AC2", "failed", text)];
    const proof = { criteria, tests: "", cost: "", duration: "" };
    return draftFollowUps(api, "o/r", { ...story, proof }, [{ id: "AC2", kind: "broken" }]);
  };
  await expect(of("Given another text")).rejects.toThrow("other words");
  expect(await of("Given a sold painting…")).toHaveLength(1);
});

it("AC6 of #426 says which story is there when the comment fails", async () => {
  const { api } = setUp("comments");
  await expect(createFollowUps(api, "o/r", story, [{ id: "AC2", kind: "broken" }])).rejects.toThrow(
    "#21 is created, but",
  );
});

it("AC6 of #426 believes only a person of the repo", () => {
  const body = "x\n\n<!-- forge:moved AC2 #21 -->";
  const by = (authorAssociation: string, __typename = "User") => ({
    nodes: [{ body, authorAssociation, author: { login: "a", __typename } }],
  });
  expect(movedIn(by("OWNER"))).toEqual([{ id: "AC2", to: 21 }]);
  expect(movedIn(by("NONE"))).toEqual([]);
  expect(movedIn(by("COLLABORATOR", "Bot"))).toEqual([]);
});
