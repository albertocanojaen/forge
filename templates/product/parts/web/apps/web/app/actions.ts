"use server";

import { newNoteSchema } from "@app/contracts";
import { revalidatePath } from "next/cache";
import { addNote } from "./api.ts";

export async function saveNote(form: FormData): Promise<void> {
  const note = newNoteSchema.safeParse({ text: form.get("text") });
  if (!note.success) return;
  await addNote(note.data);
  revalidatePath("/");
}
