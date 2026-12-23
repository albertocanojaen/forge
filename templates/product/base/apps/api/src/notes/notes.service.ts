import type { NewNote, Note } from "@app/contracts";
import type { Database } from "@app/db";
import { Inject, Injectable } from "@nestjs/common";
import { DATABASE } from "../database.ts";

@Injectable()
export class NotesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(): Promise<Note[]> {
    const notes = await this.db.note.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    return notes.map(toNote);
  }

  async add({ text }: NewNote): Promise<Note> {
    return toNote(await this.db.note.create({ data: { text } }));
  }
}

const toNote = ({ id, text, createdAt }: { id: string; text: string; createdAt: Date }): Note => ({
  id,
  text,
  createdAt: createdAt.toISOString(),
});
