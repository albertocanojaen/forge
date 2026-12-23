import { createHash, timingSafeEqual } from "node:crypto";
import { type Context, Hono } from "hono";

/** The files of the built page, by their path, such as "assets/index.js". */
export type PageFiles = ReadonlyMap<string, { type: string; body: Uint8Array<ArrayBuffer> }>;

export type AppOptions = {
  /** Changes with every start. It is the first part of every path. */
  token: string;
  /** Only known after the start, because the port can be any free one. */
  port: () => number;
  page: PageFiles;
};

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  // The token is in the address.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** Same time for every wrong token, so nobody can find it one character at a time. */
const same = (a: string, b: string) => {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
};

/** The app of `forge ui`. Nothing is answered before the three checks at the top. */
export function createApp({ token, port, page }: AppOptions) {
  const app = new Hono();

  const refuse = (c: Context, why: string) =>
    c.json({ error: `${why} Open the address that "forge ui" printed.` }, 403, HEADERS);
  app.use(async (c, next) => {
    const hosts = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    // Another site can point its own name at this computer, but then the host is that name.
    const host = c.req.header("host") ?? "";
    if (!hosts.includes(host)) return refuse(c, "This is not the address of Forge.");
    const origin = c.req.header("origin");
    if (origin !== undefined && origin !== `http://${host}`)
      return refuse(c, "This request comes from another page.");
    if (!same(c.req.path.split("/")[1] ?? "", token))
      return refuse(c, "The address has no token, or one of an earlier start.");
    await next();
    for (const [name, value] of Object.entries(HEADERS)) c.header(name, value);
  });

  app.get("/:token/*", (c) => {
    const path = c.req.path.split("/").slice(2).join("/");
    const file = page.get(path || "index.html");
    if (!file) return c.json({ error: "There is nothing at this address." }, 404);
    return c.body(file.body, 200, { "content-type": file.type });
  });
  return app;
}
