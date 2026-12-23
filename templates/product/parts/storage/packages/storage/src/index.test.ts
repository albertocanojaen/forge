import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { folderStorage, openStorage, s3Storage } from "./index.ts";

const folder = mkdtempSync(join(tmpdir(), "files-"));
after(() => rmSync(folder, { recursive: true }));

const S3 = {
  S3_ENDPOINT: "https://s3.example.com",
  S3_REGION: "eu-west-1",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "not-a-real-secret",
  S3_BUCKET: "shop",
};
const kept = new Map<string, Uint8Array<ArrayBuffer>>();
/** Does what S3 does, without a network. */
const fakeS3: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  assert.match(request.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 Credential=id\//);
  if (request.method === "PUT") kept.set(request.url, new Uint8Array(await request.arrayBuffer()));
  if (request.method === "DELETE") kept.delete(request.url);
  const found = kept.get(request.url);
  if (request.method === "GET") return new Response(found, { status: found ? 200 : 404 });
  return new Response();
};

for (const [name, storage] of [
  ["a folder", folderStorage(folder)],
  ["S3", s3Storage(S3, fakeS3)],
] as const) {
  test(`${name} keeps, gives and removes a file`, async () => {
    const content = new Uint8Array([0, 1, 255]);
    await storage.put("files/a-1", content);
    assert.deepEqual(new Uint8Array((await storage.get("files/a-1")) ?? []), content);
    await storage.remove("files/a-1");
    assert.equal(await storage.get("files/a-1"), undefined);
    await assert.rejects(async () => storage.get("../secret"), /Wrong key/);
  });
}

test("the fake S3 got the right address", async () => {
  await s3Storage(S3, fakeS3).put("a", new Uint8Array([1]));
  assert.deepEqual([...kept.keys()], ["https://s3.example.com/shop/a"]);
});

test("says which setting of S3 is missing", () => {
  assert.throws(() => openStorage({ ...S3, S3_ENDPOINT: "" }), /S3_ENDPOINT/);
});
