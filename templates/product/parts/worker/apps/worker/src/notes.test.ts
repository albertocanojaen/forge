import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startTestApi, type TestApi } from "@app/api/testing";
import { runNextJob } from "@app/jobs";
import { createHandlers } from "./handlers.ts";

let api: TestApi;
before(async () => {
  api = await startTestApi();
});
after(() => api.close());

test("the worker counts the words of a note that the API got", async () => {
  await fetch(`${api.url}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Buy more milk" }),
  });
  assert.equal(await runNextJob(api.db, createHandlers(api.db)), "done");
  assert.equal((await api.db.noteLength.findFirstOrThrow()).words, 3);
});
