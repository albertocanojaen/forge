import type { Database } from "@app/db";
import type { Handlers } from "@app/jobs";

/** What each job does. A new kind of job starts in `JOBS` of `@app/jobs`. */
export const createHandlers = (db: Database): Handlers => ({
  "note.added": async ({ noteId }) => {
    const note = await db.note.findUnique({ where: { id: noteId } });
    // Somebody deleted it.
    if (!note) return;
    const words = note.text.split(/\s+/).length;
    // Also right when the job runs twice.
    await db.noteLength.upsert({ where: { noteId }, create: { noteId, words }, update: { words } });
  },
});
