import { createHash } from "node:crypto";

export type Write = { path: string; body: Record<string, unknown> };

/** A small GitHub in memory with one repo, for tests. It keeps every write. */
export function fakeRepo(files: Record<string, string>, answers: Record<string, unknown> = {}) {
  const writes: Write[] = [];
  const sha = "a".repeat(40);
  const hash = (text: string) => createHash("sha1").update(text).digest("hex");
  const list = (folder: string) => {
    const inside = Object.keys(files).flatMap((path) =>
      path.startsWith(folder) ? [path.slice(folder.length)] : [],
    );
    return [...new Set(inside.map((path) => path.split("/")[0] ?? ""))].map((path) => {
      const isFile = inside.includes(path);
      return { path, type: isFile ? "blob" : "tree", mode: isFile ? "100644" : "040000" };
    });
  };
  const send: typeof fetch = async (address, init) => {
    const url = new URL(String(address));
    const path = decodeURIComponent(url.pathname.replace(/^\/repos\/[^/]+\/[^/]+\/?/, ""));
    if (path === "graphql" || url.pathname === "/graphql") {
      const { variables } = JSON.parse(String(init?.body)) as { variables: Record<string, string> };
      const repository = Object.entries(variables).flatMap(([key, place]) => {
        if (!/^p\d+$/.test(key)) return [];
        const text = files[place.slice(place.indexOf(":") + 1)];
        return [[`f${key.slice(1)}`, text === undefined ? null : { text, isTruncated: false }]];
      });
      return Response.json({ data: { repository: Object.fromEntries(repository) } });
    }
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push({ path, body });
      const failure = answers[`POST ${path}`];
      if (typeof failure === "number") return new Response("{}", { status: failure });
      if (path === "pulls") {
        return Response.json({ number: 9, html_url: "https://github.com/o/r/pull/9" });
      }
      return Response.json({ sha: hash(JSON.stringify(body)) }, { status: 201 });
    }
    // With the query, for a file that is different in another branch.
    const own = answers[path + url.search] ?? answers[path];
    if (typeof own === "number") return new Response("{}", { status: own });
    if (own !== undefined) return Response.json(own);
    if (path === "") return Response.json({ default_branch: "main", owner: { type: "User" } });
    if (path === "git/ref/heads/main" || path === "git/ref/heads/staging")
      return Response.json({ object: { sha } });
    if (path === `git/commits/${sha}`) return Response.json({ tree: { sha: "b".repeat(40) } });
    if (path === `git/trees/${sha}` && url.searchParams.has("recursive")) {
      const tree = Object.keys(files).map((path) => ({ path, type: "blob", mode: "100644" }));
      return Response.json({ tree, truncated: false });
    }
    if (path === `git/trees/${sha}`) return Response.json({ tree: list(""), truncated: false });
    const folder = path.startsWith(`git/trees/${sha}:`) ? path.split(":")[1] : undefined;
    const tree = folder ? list(`${folder}/`) : [];
    if (tree.length > 0) return Response.json({ tree, truncated: false });
    const text = path.startsWith("contents/") ? files[path.slice(9)] : undefined;
    if (text === undefined) return new Response("{}", { status: 404 });
    const content = Buffer.from(text).toString("base64");
    return Response.json({ type: "file", encoding: "base64", content });
  };
  return { send, writes, sha };
}
