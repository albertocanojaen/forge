import "global-jsdom/register";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Notes } from "./notes.tsx";

afterEach(cleanup);

test("says when there are no notes", () => {
  render(<Notes notes={[]} save={() => {}} />);
  assert.ok(screen.getByText("There are no notes yet."));
});

test("shows each note as text", () => {
  const note = { id: "1", text: "<b>milk</b>", createdAt: "2026-01-01T00:00:00Z" };
  render(<Notes notes={[note]} save={() => {}} />);
  assert.equal(screen.getByRole("listitem").textContent, "<b>milk</b>");
});
