import { z } from "zod";

/** What the API takes and gives. The page and the API both use it, so they always agree. */
export const newNoteSchema = z.strictObject({ text: z.string().trim().min(1).max(500) });
export type NewNote = z.infer<typeof newNoteSchema>;

export const noteSchema = z.object({ id: z.string(), text: z.string(), createdAt: z.string() });
export type Note = z.infer<typeof noteSchema>;
