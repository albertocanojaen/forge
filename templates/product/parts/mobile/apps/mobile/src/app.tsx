import type { Note } from "@app/contracts";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { listNotes } from "./api.ts";
import { Notes } from "./notes.tsx";

export function App() {
  const [notes, setNotes] = useState<Note[]>();
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setNotes(await listNotes());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  return (
    <>
      <StatusBar style="auto" />
      <Notes notes={notes} failed={failed} onRetry={load} />
    </>
  );
}
