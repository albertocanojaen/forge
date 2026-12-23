import { type NewNote, type Note, noteSchema } from "@app/contracts";

/** The API, as the server of the page sees it. The browser never talks to it. */
async function call(path: string, init?: RequestInit): Promise<unknown> {
  const url = process.env.API_URL ?? "http://localhost:4000";
  const response = await fetch(`${url}${path}`, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`The API answered ${response.status} for ${path}.`);
  return response.json();
}

export const listNotes = async (): Promise<Note[]> =>
  noteSchema.array().parse(await call("/notes"));

export const addNote = async (note: NewNote): Promise<Note> =>
  noteSchema.parse(
    await call("/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(note),
    }),
  );
