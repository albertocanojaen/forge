import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { noteSchema } from "@app/contracts";
import { startTestApi, type TestApi } from "../testing.ts";

let api: TestApi;
before(async () => {
  api = await startTestApi();
});
after(() => api.close());

const post = (body: unknown) =>
  fetch(`${api.url}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("adds a note and lists it", async () => {
  assert.equal((await post({ text: " Buy milk " })).status, 201);
  const notes = noteSchema.array().parse(await (await fetch(`${api.url}/notes`)).json());
  assert.deepEqual(
    notes.map(({ text }) => text),
    ["Buy milk"],
  );
});

test("refuses an empty note", async () => {
  assert.equal((await post({ text: " " })).status, 400);
  assert.equal((await post({ text: "a", admin: true })).status, 400);
});

test("is healthy when the database answers", async () => {
  assert.deepEqual(await (await fetch(`${api.url}/health`)).json(), { ok: true });
});
