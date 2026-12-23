import { type Note, noteSchema } from "@app/contracts";

/** An installed app has no server of its own, so the address is a part of the build. */
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000";

export async function listNotes(url = API_URL): Promise<Note[]> {
  const response = await fetch(`${url}/notes`);
  if (!response.ok) throw new Error(`The API answered ${response.status}.`);
  return noteSchema.array().parse(await response.json());
}
