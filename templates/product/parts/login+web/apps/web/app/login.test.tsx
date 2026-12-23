import "./testing.ts";
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoginForm } from "./login/form.tsx";

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("signs a person in", async () => {
  const call = mock.method(globalThis, "fetch", async () => Response.json({}));
  const done = mock.fn();
  render(<LoginForm onDone={done} />);
  fill("Email", "ann@example.com");
  fill("Password", "a long password");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => assert.equal(done.mock.callCount(), 1));
  assert.equal(call.mock.calls[0]?.arguments[0], "/api/auth/sign-in/email");
});

test("says what is wrong, and stays", async () => {
  mock.method(globalThis, "fetch", async () =>
    Response.json({ message: "Invalid email or password" }, { status: 401 }),
  );
  const done = mock.fn();
  render(<LoginForm onDone={done} />);
  fireEvent.click(screen.getByRole("button", { name: "I am new here" }));
  fill("Name", "Ann");
  fill("Email", "ann@example.com");
  fill("Password", "a long password");
  fireEvent.click(screen.getByRole("button", { name: "Create the account" }));
  assert.equal((await screen.findByRole("alert")).textContent, "Invalid email or password");
  assert.equal(done.mock.callCount(), 0);
});
