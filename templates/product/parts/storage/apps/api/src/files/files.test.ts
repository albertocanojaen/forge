import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileSchema, MAX_FILE_BYTES } from "@app/contracts";
import { startTestApi, type TestApi } from "../testing.ts";

let api: TestApi;
before(async () => {
  api = await startTestApi();
});
after(() => api.close());

const send = (content: Uint8Array<ArrayBuffer>, type = "image/png", name = "a b.png") =>
  fetch(`${api.url}/files?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": type },
    body: content,
  });

test("keeps a file and gives it back", async () => {
  const response = await send(new Uint8Array([1, 2, 3]));
  assert.equal(response.status, 201);
  const file = fileSchema.parse(await response.json());
  assert.equal(file.size, 3);
  const got = await fetch(`${api.url}/files/${file.id}`);
  assert.equal(got.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await got.arrayBuffer())], [1, 2, 3]);
});

test("refuses a page, an empty file and a large one", async () => {
  assert.equal((await send(new Uint8Array([1]), "text/html")).status, 400);
  assert.equal((await send(new Uint8Array())).status, 400);
  assert.equal((await send(new Uint8Array(MAX_FILE_BYTES + 1))).status, 413);
  assert.equal(await api.db.file.count({ where: { size: { not: 3 } } }), 0);
});

test("does not find an unknown file", async () => {
  assert.equal((await fetch(`${api.url}/files/${crypto.randomUUID()}`)).status, 404);
  assert.equal((await fetch(`${api.url}/files/..%2Fsecret`)).status, 400);
});
