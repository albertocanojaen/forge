"use client";

import { MIN_PASSWORD } from "@app/contracts";
import { type FormEvent, useState } from "react";
import { send } from "./send.ts";

const open = (path: string) => window.location.assign(path);

export function LoginForm({ onDone = () => open("/account") }: { onDone?: () => void }) {
  const [isNew, setIsNew] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, email, password } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    const wrong = isNew
      ? await send("sign-up/email", { name, email, password })
      : await send("sign-in/email", { email, password });
    setBusy(false);
    setProblem(wrong);
    if (!wrong) onDone();
  };
  return (
    <main>
      <h1>{isNew ? "Create an account" : "Sign in"}</h1>
      <form onSubmit={submit}>
        {isNew && (
          <p>
            <label>
              Name <input name="name" autoComplete="name" required />
            </label>
          </p>
        )}
        <p>
          <label>
            Email <input name="email" type="email" autoComplete="email" required />
          </label>
        </p>
        <p>
          <label>
            Password{" "}
            <input
              name="password"
              type="password"
              autoComplete={isNew ? "new-password" : "current-password"}
              minLength={isNew ? MIN_PASSWORD : undefined}
              required
            />
          </label>
        </p>
        {problem && <p role="alert">{problem}</p>}
        <button type="submit" disabled={busy}>
          {isNew ? "Create the account" : "Sign in"}
        </button>
      </form>
      <button type="button" onClick={() => setIsNew(!isNew)}>
        {isNew ? "I have an account" : "I am new here"}
      </button>
    </main>
  );
}
