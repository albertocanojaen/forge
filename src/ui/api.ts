import { useCallback, useEffect, useState } from "react";

/** Asks the server of `forge ui`. Every error has a text for people. */
export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    // Relative, because the address of the page has the token.
    response = await fetch(`../api/${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("Forge is not running any more. Start `forge ui` again in a terminal.");
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  throw new Error(answer.error ?? `Forge answered ${response.status}. Try again.`);
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export type Loaded<T> = {
  /** Stays when a later request fails, so the page does not go empty. */
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => void;
};

/** Loads now and again after `seconds`, but not while nobody sees the page. */
export function useLoad<T>(path: string, seconds?: (data: T | undefined) => number): Loaded<T> {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path });
  const [turn, setTurn] = useState(0);
  const [loading, setLoading] = useState(true);
  const current = state.path === path ? state : { path };
  const wait = seconds?.(current.data);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new turn loads again.
  useEffect(() => {
    let gone = false;
    setLoading(true);
    call<T>(path)
      .then(
        (data) => !gone && setState({ path, data }),
        (error) =>
          !gone &&
          setState((old) => ({ ...(old.path === path ? old : { path }), error: messageOf(error) })),
      )
      .finally(() => !gone && setLoading(false));
    return () => {
      gone = true;
    };
  }, [path, turn]);

  const reload = useCallback(() => setTurn((old) => old + 1), []);
  useEffect(() => {
    if (wait === undefined || loading) return;
    let due = false;
    const load = () => {
      due = document.hidden;
      if (!due) reload();
    };
    const timer = setTimeout(load, wait * 1_000);
    const seen = () => due && load();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [wait, loading, reload]);

  return { data: current.data, error: current.error, loading, reload };
}
