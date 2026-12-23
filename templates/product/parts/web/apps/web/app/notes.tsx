import type { Note } from "@app/contracts";

type Props = { notes: Note[]; save: (form: FormData) => void | Promise<void> };

/** This is the example of the template. Replace it with your first story. */
export function Notes({ notes, save }: Props) {
  return (
    <main>
      <h1>__NAME__</h1>
      <form action={save}>
        <label>
          New note <input name="text" required maxLength={500} />
        </label>{" "}
        <button type="submit">Add</button>
      </form>
      {notes.length === 0 ? (
        <p>There are no notes yet.</p>
      ) : (
        <ul>
          {notes.map(({ id, text }) => (
            <li key={id}>{text}</li>
          ))}
        </ul>
      )}
    </main>
  );
}
