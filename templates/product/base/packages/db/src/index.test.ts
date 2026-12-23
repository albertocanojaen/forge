import assert from "node:assert/strict";
import { test } from "node:test";
import { testDatabase } from "./testing.ts";

test("the migrations make the tables that the schema describes", async () => {
  const { db, close } = await testDatabase();
  try {
    const { id } = await db.note.create({ data: { text: "Hello" } });
    assert.equal((await db.note.findUniqueOrThrow({ where: { id } })).text, "Hello");
  } finally {
    await close();
  }
});
