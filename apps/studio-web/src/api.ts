import { QueryClient, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

/** Where the server answers. Relative, because the address of the page has the token. */
export const addressOf = (path: string) => `api/${path}`;

/** GitHub wants no more questions for some time. */
export class WaitError extends Error {
  constructor(
    text: string,
    readonly seconds: number,
  ) {
    super(text);
  }
}

/** These change nothing that another screen shows, and some come with every key. */
const QUIET = /\/agent\/(keys|size)$|\/check$/;
/** GitHub can need some seconds until its lists have a change. */
const LATE_MS = 4_000;

/** Loads all that is on the screen again, now and once more when GitHub is late. */
function refreshAll() {
  const again = () =>
    queries.invalidateQueries({ predicate: ({ state }) => !mustWait(state.error) });
  again();
  setTimeout(again, LATE_MS);
}
const mustWait = (error: unknown) => error instanceof WaitError;

/** Asks the server of `forge ui`. Every error has a text for people. */
export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(addressOf(path), {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("Forge is not running any more. Start `forge ui` again in a terminal.");
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) {
    if (method !== "GET" && !QUIET.test(path)) refreshAll();
    return answer;
  }
  if (answer.wait) throw new WaitError(answer.error, answer.wait);
  throw new Error(answer.error ?? `Forge answered ${response.status}. Try again.`);
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const queries = new QueryClient({
  defaultOptions: {
    queries: {
      // The server is on this computer, so a second try gives the same answer.
      retry: false,
      networkMode: "always",
      // Who comes back sees what is true now, but not when GitHub wants a pause.
      refetchOnWindowFocus: ({ state }) => !mustWait(state.error),
    },
  },
});

/** Loads this again wherever it is shown. */
export const refresh = (path: string) => queries.invalidateQueries({ queryKey: [path] });

export type Loaded<T> = {
  /** Stays when a later request fails, so the page does not go empty. */
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  /** When `data` came. */
  at: Date;
  reload: () => void;
};

/** For a screen that does not say how often it asks, because its data costs more or changes less. */
const SLOW_S = 300;
/** Coming back twice in this time asks once. */
const FRESH_MS = 3_000;

/** Loads now and again after `seconds`, but not while nobody sees the page. 0 is never. */
export function useLoad<T>(
  path: string,
  seconds?: (data: T | undefined) => number,
  enabled = true,
): Loaded<T> {
  const { data, error, isFetching, dataUpdatedAt, refetch } = useQuery({
    enabled,
    queryKey: [path],
    queryFn: () => call<T>(path),
    staleTime: seconds ? FRESH_MS : 10 * FRESH_MS,
    refetchInterval: ({ state }) => {
      if (state.error instanceof WaitError) return state.error.seconds * 1_000;
      return (seconds ? seconds(state.data) : SLOW_S) * 1_000 || false;
    },
  });
  const reload = useCallback(async () => {
    const { isSuccess } = await refetch();
    // What was wrong is often the same everywhere, such as a missing login.
    if (isSuccess) {
      queries.refetchQueries({
        type: "active",
        predicate: ({ state }) => state.status === "error",
      });
    }
  }, [refetch]);
  return {
    data,
    error: error ? messageOf(error) : undefined,
    loading: isFetching,
    at: new Date(dataUpdatedAt),
    reload,
  };
}
