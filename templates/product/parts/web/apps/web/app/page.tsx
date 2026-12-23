import { saveNote } from "./actions.ts";
import { listNotes } from "./api.ts";
import { Notes } from "./notes.tsx";

// The notes change, so the page is made for every request.
export const dynamic = "force-dynamic";

export default async function Page() {
  return <Notes notes={await listNotes()} save={saveNote} />;
}
