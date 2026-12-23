import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import { startTestApi, type TestApi } from "@app/api/testing";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { listNotes } from "./api.ts";
import { Notes } from "./notes.tsx";

let api: TestApi;
before(async () => {
  api = await startTestApi();
});
after(() => api.close());
afterEach(cleanup);

test("shows a note of the API", async () => {
  await api.db.note.create({ data: { text: "Buy milk" } });
  render(<Notes notes={await listNotes(api.url)} failed={false} onRetry={() => {}} />);
  assert.ok(screen.getByText("Buy milk"));
});

test("says when there is no connection, and tries again", () => {
  const retry = mock.fn();
  render(<Notes notes={undefined} failed onRetry={retry} />);
  assert.ok(screen.getByRole("alert"));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  assert.equal(retry.mock.callCount(), 1);
});
