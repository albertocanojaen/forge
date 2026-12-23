import type { NewNote, Note } from "@app/contracts";
import type { Database } from "@app/db";
import { Inject, Injectable } from "@nestjs/common";
import { DATABASE } from "../database.ts";
// forge:imports

@Injectable()
export class NotesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(): Promise<Note[]> {
    const notes = await this.db.note.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    return notes.map(toNote);
  }

  async add({ text }: NewNote): Promise<Note> {
    // One transaction, so a change and all that belongs to it happen together or not at all.
    return this.db.$transaction(async (tx) => {
      const note = await tx.note.create({ data: { text } });
      // forge:added
      return toNote(note);
    });
  }
}

const toNote = ({ id, text, createdAt }: { id: string; text: string; createdAt: Date }): Note => ({
  id,
  text,
  createdAt: createdAt.toISOString(),
});
