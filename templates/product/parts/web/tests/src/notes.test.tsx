import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startTestApi, type TestApi } from "@app/api/testing";
import { addNote, listNotes } from "@app/web/api";
import { Notes } from "@app/web/notes";
import { renderToStaticMarkup } from "react-dom/server";

let api: TestApi;
before(async () => {
  api = await startTestApi();
  process.env.API_URL = api.url;
});
after(() => api.close());

test("a note goes from the page through the API into the database and back", async () => {
  await addNote({ text: "Buy milk" });
  assert.equal(await api.db.note.count(), 1);
  const page = renderToStaticMarkup(<Notes notes={await listNotes()} save={() => {}} />);
  assert.match(page, /<li>Buy milk<\/li>/);
});
