import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { call, messageOf, queries } from "../api.js";
import { Button, IconButton } from "./button.js";
import { Icon } from "./icon.js";

type Toast = { id: number; text: ReactNode; bad?: boolean; undo?: () => Promise<void> };

/** More would hide the page. */
const MOST = 3;
const SECONDS = 7;
/** Long enough to read it, and to notice a mistake. */
const SECONDS_TO_UNDO = 15;

let toasts: Toast[] = [];
let last = 0;
const watchers = new Set<() => void>();
function set(next: Toast[]) {
  toasts = next;
  for (const watcher of watchers) watcher();
}
const remove = (id: number) => set(toasts.filter((one) => one.id !== id));

/** Says that something worked. What went wrong belongs next to its button. */
export function notify(text: ReactNode, more: Pick<Toast, "bad" | "undo"> = {}) {
  set([...toasts, { id: ++last, text, ...more }].slice(-MOST));
}

/** What the server gives when it can take a change back. */
export type Undoable = { undo: string };

/** Offers to take back a change of the server. `loads` is what the page reads again after that. */
export function notifyUndo(text: ReactNode, { undo }: Undoable, loads: string[], back = "") {
  notify(text, {
    undo: async () => {
      await call("undo", "POST", { id: undo });
      await Promise.all(loads.map((path) => queries.invalidateQueries({ queryKey: [path] })));
      if (back) location.hash = back;
    },
  });
}

/** The notifications, over the page and above a bar at its end. */
export function Toasts() {
  const shown = useSyncExternalStore(
    (changed) => {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
    () => toasts,
  );
  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className="pointer-events-none fixed right-6 bottom-24 z-10 grid w-[400px] max-w-[calc(100vw-3rem)] gap-2"
    >
      {shown.map((toast) => (
        <Item key={toast.id} toast={toast} />
      ))}
    </section>
  );
}

function Item({ toast: { id, text, bad, undo } }: { toast: Toast }) {
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (held || busy) return;
    const timer = setTimeout(() => remove(id), (undo ? SECONDS_TO_UNDO : SECONDS) * 1_000);
    return () => clearTimeout(timer);
  }, [id, undo, held, busy]);
  const takeBack = async () => {
    setBusy(true);
    try {
      await undo?.();
      notify("It is back as before.");
    } catch (error) {
      notify(messageOf(error), { bad: true });
    }
    remove(id);
  };
  return (
    <div
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="pointer-events-auto flex min-h-14 items-center gap-3 border border-ink bg-bg py-2 pr-2 pl-4 motion-safe:animate-[arrive_160ms_ease-out]"
    >
      <Icon name={bad ? "close" : "check"} className={bad ? "text-bad" : ""} />
      <p className="min-w-0 flex-1 wrap-anywhere">{text}</p>
      {undo && (
        <Button busy={busy} onClick={takeBack}>
          Undo
        </Button>
      )}
      <IconButton
        icon="close"
        size={14}
        label="Close the notification"
        onClick={() => remove(id)}
      />
    </div>
  );
}
