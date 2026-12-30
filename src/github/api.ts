import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import { refusesDrafts } from "../core/open-pulls.js";

const API = "https://api.github.com";
/** Answers to keep, so that GitHub can say "nothing changed" to the same question. */
const MOST_KEPT = 300;
/** Characters. A longer answer is asked again as a whole. */
const LONGEST_KEPT = 2_000_000;
/** When GitHub does not say how long to wait. */
const PAUSE_S = 60;

export type ApiOptions = {
  /** Asked for every request, so a new login works without a restart. */
  token: () => Promise<string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

export type Api = ReturnType<typeof createApi>;

/** GitHub with the login of a person, for the local page. The jobs in CI use `client.ts`. */
export function createApi({ token, fetch: send = fetch, timeoutMs = 15_000 }: ApiOptions) {
  /** The last answer to each GET. A question with its tag costs nothing when nothing changed. */
  const kept = new Map<string, { tag: string; text: string }>();
  let keptFor = "";

  /** Gives the answer for a good status, and explains every other one. */
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ): Promise<T> {
    const authorization = `Bearer ${await token()}`;
    // Another login can see other things.
    if (authorization !== keptFor) kept.clear();
    keptFor = authorization;
    const old = method === "GET" ? kept.get(path) : undefined;
    let status: number;
    let headers: Headers;
    let text: string;
    try {
      const response = await send(`${API}/${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization,
          "user-agent": "forge",
          "x-github-api-version": "2022-11-28",
          ...(old && { "if-none-match": old.tag }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      ({ status, headers } = response);
      text = await response.text();
    } catch {
      throw new ExplainedError(
        "Forge cannot reach GitHub. Check your network and https://www.githubstatus.com, and try again.",
      );
    }
    if (status === 401) {
      throw new ExplainedError(
        "GitHub does not accept your login any more. Run `gh auth login` in a terminal and try again.",
      );
    }
    if (
      status === 429 ||
      (status === 403 &&
        (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))
    ) {
      throw new TooManyError(pauseOf(headers));
    }
    if (status === 304 && old) {
      status = 200;
      text = old.text;
    }
    if (status === 404 || status === 403) throw new NoAccessError(status);
    if (refusesDrafts(status, text)) throw new NoDraftsError();
    if (status < 200 || status > 299) {
      throw new ExplainedError(`GitHub answered ${status}. Try again in a minute.`);
    }
    const tag = headers.get("etag");
    if (method === "GET" && tag && text.length <= LONGEST_KEPT && authorization === keptFor) {
      // Last in the map, so that the first one is the one that nobody asked for the longest.
      kept.delete(path);
      kept.set(path, { tag, text });
      for (const first of kept.keys()) {
        if (kept.size <= MOST_KEPT) break;
        kept.delete(first);
      }
    }
    const answer = schema.safeParse(text ? JSON.parse(text) : undefined);
    if (answer.success) return answer.data;
    throw new ExplainedError(
      "GitHub gave an answer that Forge does not understand. Update Forge and try again.",
    );
  }

  /**
   * The log of a job. GitHub gives an address elsewhere that works for a minute without a login, so
   * the token does not go there.
   */
  async function log(path: string): Promise<string> {
    const authorization = `Bearer ${await token()}`;
    const signal = AbortSignal.timeout(timeoutMs);
    const headers = { authorization, "user-agent": "forge", "x-github-api-version": "2022-11-28" };
    const first = await send(`${API}/${path}`, { headers, redirect: "manual", signal });
    const address = first.headers.get("location");
    if (first.status !== 302 || !address?.startsWith("https://")) {
      throw new NoAccessError(first.status);
    }
    const answer = await send(address, { redirect: "error", signal });
    if (!answer.ok) throw new NoAccessError(answer.status);
    return await answer.text();
  }

  return {
    log,
    get: request as <T>(path: string, schema: z.ZodType<T>) => Promise<T>,
    post: request as <T>(path: string, schema: z.ZodType<T>, body: unknown) => Promise<T>,
    patch: <T>(path: string, schema: z.ZodType<T>, body: unknown) =>
      request(path, schema, body, "PATCH"),
    put: <T>(path: string, schema: z.ZodType<T>, body: unknown) =>
      request(path, schema, body, "PUT"),
    remove: (path: string) => request(path, z.unknown(), undefined, "DELETE"),
    query: <T>(query: string, variables: Record<string, unknown>, schema: z.ZodType<T>) =>
      request("graphql", schema, { query, variables }),
  };
}

/** Seconds until GitHub answers again, by what it says itself. */
function pauseOf(headers: Headers): number {
  const wait = Number(headers.get("retry-after"));
  const reset = Number(headers.get("x-ratelimit-reset")) - Date.now() / 1000;
  const seconds = wait > 0 ? wait : reset;
  return seconds > 0 && seconds < 3_700 ? Math.ceil(seconds) : PAUSE_S;
}

/** The page asks less often until `seconds` are over. */
export class TooManyError extends ExplainedError {
  constructor(readonly seconds: number) {
    super(
      `Your login has used up its requests to GitHub for now. Wait some minutes and try again. GitHub answers again in about ${Math.ceil(seconds / 60)} min.`,
    );
  }
}

/** For a private repo of a free account. */
export class NoDraftsError extends ExplainedError {
  constructor() {
    super("This repo has no draft pull requests.");
  }
}

/** GitHub says "not found" too when the login may not see something. */
export class NoAccessError extends ExplainedError {
  constructor(readonly status: number) {
    super(
      "GitHub does not have this, or your login has no access to it. Check both and try again.",
    );
  }
}
