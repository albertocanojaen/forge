import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Database } from "@app/db";
import { testDatabase } from "@app/db/testing";
import { addJob, MAX_ATTEMPTS, runNextJob } from "./index.ts";

let db: Database;
let close: () => Promise<void>;
let ran: string[];
let broken: boolean;
before(async () => {
  ({ db, close } = await testDatabase());
});
after(() => close());
beforeEach(async () => {
  await db.job.deleteMany();
  ran = [];
  broken = false;
});

const handlers = {
  "note.added": async ({ noteId }: { noteId: string }) => {
    ran.push(noteId);
    if (broken) throw new Error("The other service is down");
  },
};
const later = (seconds: number) => new Date(Date.now() + seconds * 1_000);

test("runs a job once", async () => {
  await addJob(db, "note.added", { noteId: "1" });
  assert.equal(await runNextJob(db, handlers), "done");
  assert.equal(await runNextJob(db, handlers, later(10_000)), "none");
  assert.deepEqual(ran, ["1"]);
});

test("runs a failed job again, but only later and not forever", async () => {
  broken = true;
  await addJob(db, "note.added", { noteId: "1" });
  assert.equal(await runNextJob(db, handlers), "failed");
  assert.equal(await runNextJob(db, handlers, later(5)), "none");
  broken = false;
  assert.equal(await runNextJob(db, handlers, later(30)), "done");

  broken = true;
  await addJob(db, "note.added", { noteId: "2" });
  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    assert.equal(await runNextJob(db, handlers, later(i * 1_000)), "failed");
  }
  assert.equal(await runNextJob(db, handlers, later(100_000)), "none");
  assert.equal((await db.job.findFirstOrThrow()).error, "The other service is down");
});

test("adds no job when its transaction fails", async () => {
  const change = db.$transaction(async (tx) => {
    await addJob(tx, "note.added", { noteId: "1" });
    throw new Error("no");
  });
  await assert.rejects(change);
  assert.equal(await runNextJob(db, handlers), "none");
});
