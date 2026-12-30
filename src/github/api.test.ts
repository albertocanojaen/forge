import { expect, it } from "vitest";
import { z } from "zod";
import { createApi, TooManyError } from "./api.js";

it("AC3 of #364 asks with the tag of the last answer, and uses that answer when nothing changed", async () => {
  let token = "a";
  const tags: (string | null)[] = [];
  const send: typeof fetch = async (_url, init) => {
    const tag = new Headers(init?.headers).get("if-none-match");
    tags.push(tag);
    if (tag) return new Response(null, { status: 304 });
    return new Response('{ "x": 1 }', { headers: { etag: 'W/"1"' } });
  };
  const api = createApi({ token: async () => token, fetch: send });
  const read = () => api.get("repos/o/r", z.object({ x: z.number() }));
  expect([await read(), await read()]).toEqual([{ x: 1 }, { x: 1 }]);
  // Another login never gets what the first one could see.
  token = "b";
  expect(await read()).toEqual({ x: 1 });
  await api.post("repos/o/r", z.unknown(), {});
  expect(tags).toEqual([null, 'W/"1"', null, null]);
});

it.each([
  [429, { "retry-after": "90" }, 90],
  [403, { "retry-after": "30" }, 30],
  [403, { "x-ratelimit-remaining": "0" }, 60],
])("AC5 of #364 says how long to wait after status %i", async (status, headers, seconds) => {
  const send: typeof fetch = async () => new Response("{}", { status, headers });
  const api = createApi({ token: async () => "t", fetch: send });
  const error = await api.get("x", z.unknown()).catch((error: unknown) => error);
  expect(error).toBeInstanceOf(TooManyError);
  expect(error).toMatchObject({ seconds });
});
