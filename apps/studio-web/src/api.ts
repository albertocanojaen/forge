import { QueryClient, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

/** Where the server answers. Relative, because the address of the page has the token. */
export const addressOf = (path: string) => `api/${path}`;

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
  if (response.ok) return answer;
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
      // Every question can be one to GitHub. The screens say how often they ask.
      refetchOnWindowFocus: false,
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

/** Loads now and again after `seconds`, but not while nobody sees the page. */
export function useLoad<T>(
  path: string,
  seconds?: (data: T | undefined) => number,
  enabled = true,
): Loaded<T> {
  const { data, error, isFetching, dataUpdatedAt, refetch } = useQuery({
    enabled,
    queryKey: [path],
    queryFn: () => call<T>(path),
    refetchInterval: ({ state }) => (seconds ? seconds(state.data) * 1_000 : false),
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
