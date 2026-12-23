import { createHash, timingSafeEqual } from "node:crypto";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { ExplainedError } from "../core/failure.js";
import type { Api } from "../github/api.js";
import { readStories } from "../github/stories.js";
import { type RepoList, repoName } from "./repo-list.js";

/** The files of the built page, by their path, such as "assets/index.js". */
export type PageFiles = ReadonlyMap<string, { type: string; body: Uint8Array<ArrayBuffer> }>;

export type AppOptions = {
  /** Changes with every start. It is the first part of every path. */
  token: string;
  /** Only known after the start, because the port can be any free one. */
  port: () => number;
  page: PageFiles;
  repos: RepoList;
  api: Api;
  log: (line: string) => void;
};

const availableSchema = z.array(
  z.object({ full_name: repoName, private: z.boolean(), archived: z.boolean() }),
);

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
export function createApp({ token, port, page, repos, api, log }: AppOptions) {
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

  app.onError((error, c) => {
    if (error instanceof ExplainedError) return c.json({ error: error.message }, 502, HEADERS);
    // As JSON, so its text cannot send commands to the terminal.
    log(`Error: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
    const text = "Forge made a mistake. The terminal of `forge ui` says more.";
    return c.json({ error: text }, 500, HEADERS);
  });

  app.notFound((c) => c.json({ error: "There is nothing at this address." }, 404, HEADERS));

  const repoOf = (c: Context) => {
    const repo = repoName.safeParse(`${c.req.param("owner")}/${c.req.param("name")}`);
    if (repo.success) return repo.data;
    throw new ExplainedError('This is not the name of a repo. It looks like "owner/name".');
  };
  app.get("/:token/api/repos", (c) => c.json({ repos: repos.read() }));
  app.put("/:token/api/repos/:owner/:name", (c) => c.json({ repos: repos.add(repoOf(c)) }));
  app.delete("/:token/api/repos/:owner/:name", (c) => c.json({ repos: repos.remove(repoOf(c)) }));
  app.get("/:token/api/available", async (c) => {
    // The repos with the newest work, which is enough to choose from. Others can be typed.
    const found = await api.get("user/repos?sort=pushed&per_page=100", availableSchema);
    const open = found.filter(({ archived }) => !archived);
    return c.json({
      repos: open.map(({ full_name, private: hidden }) => ({ name: full_name, private: hidden })),
    });
  });
  app.get("/:token/api/repos/:owner/:name/stories", async (c) =>
    c.json({ stories: await readStories(api, repoOf(c)) }),
  );

  app.get("/:token/*", (c) => {
    const path = c.req.path.split("/").slice(2).join("/");
    const file = page.get(path || "index.html");
    if (!file) return c.notFound();
    return c.body(file.body, 200, { "content-type": file.type });
  });
  return app;
}
