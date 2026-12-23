"use client";

import { useState } from "react";
import { send } from "../login/send.ts";

export function SignOut() {
  const [problem, setProblem] = useState<string>();
  const signOut = async () => {
    const wrong = await send("sign-out", {});
    setProblem(wrong);
    if (!wrong) window.location.assign("/login");
  };
  return (
    <>
      <button type="button" onClick={signOut}>
        Sign out
      </button>
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}
