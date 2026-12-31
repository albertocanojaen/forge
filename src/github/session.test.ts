import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { fakeRepo } from "./repo.fake.js";
import { readChanged, readChat, writeMessage } from "./session.js";

const body = "I want a cart.\n\n## Acceptance criteria\n\n- AC1: Given a, when b, then c.\n";

function setUp(issue: object = {}) {
  const now = { state: "open", title: "Cart", body, ...issue };
  const writes: unknown[] = [];
  const file = { status: "modified", additions: 1, deletions: 2 };
  const { send } = fakeRepo(
    {},
    {
      "issues/1": now,
      "pulls/2/files": Array.from({ length: 100 }, (_, i) => ({ ...file, filename: `${i}.png` })),
    },
  );
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      if (init?.method !== "PATCH") return send(address, init);
      const change = JSON.parse(String(init.body));
      writes.push(change);
      return Response.json(Object.assign(now, change));
    },
  });
  return { api, now, writes };
}

it("writes only over the story that the person saw", async () => {
  const { api, now, writes } = setUp();
  const { digest, messages } = await readChat(api, "o/r", 1);
  expect(messages).toEqual([]);
  const next = await writeMessage(api, "o/r", 1, { text: "Make it green.", digest });
  const after = await readChat(api, "o/r", 1);
  expect(after).toMatchObject({ digest: next, messages: [{ text: "Make it green." }] });
  // The title and everything else stays.
  expect(writes).toEqual([{ body: now.body }]);
  await expect(writeMessage(api, "o/r", 1, { text: "x", digest })).rejects.toThrow("changed after");
  expect(writes).toHaveLength(1);
});

it("AC4 AC5 of #400 corrects a criterion and adds a message in one change, only over what was seen", async () => {
  const { api, now, writes } = setUp();
  const { digest, criteria } = await readChat(api, "o/r", 1);
  expect(criteria).toEqual([{ id: "AC1", text: "Given a, when b, then c." }]);
  const answer = { text: "For a day.", criteria: { AC1: "Given a, when b, then d." }, digest };
  const next = await writeMessage(api, "o/r", 1, answer);
  expect(writes).toEqual([{ body: now.body }]);
  expect(await readChat(api, "o/r", 1)).toMatchObject({
    criteria: [{ id: "AC1", text: "Given a, when b, then d." }],
    messages: [{ text: "For a day." }],
    digest: next,
  });
  await expect(writeMessage(api, "o/r", 1, answer)).rejects.toThrow("changed after");
  const only = { text: "", criteria: { AC1: "x <!-- y" }, digest: next };
  await expect(writeMessage(api, "o/r", 1, only)).rejects.toThrow("nothing changed");
  expect(writes).toHaveLength(1);
});

it("writes nothing for a closed story, or when the story has no criteria", async () => {
  const closed = setUp({ state: "closed" });
  await expect(readChat(closed.api, "o/r", 1)).rejects.toThrow("not an open issue");
  const empty = setUp({ body: null });
  const { digest } = await readChat(empty.api, "o/r", 1);
  const wish = { text: "x", digest };
  await expect(writeMessage(empty.api, "o/r", 1, wish)).rejects.toThrow("no acceptance criteria");
  expect([...closed.writes, ...empty.writes]).toEqual([]);
});

it("says when a pull request has more files than the list", async () => {
  const { files, more } = await readChanged(setUp().api, "o/r", 2);
  expect(files[0]).toEqual({ path: "0.png", status: "modified", added: 1, removed: 2 });
  expect(more).toBe(true);
});
