import { describe, expect, it } from "vitest";
import { createGitHubClient, tokenSchema } from "./client.js";

function client(send: typeof fetch) {
  return createGitHubClient({
    apiUrl: "https://api.test",
    repo: "o/r",
    token: "t",
    fetch: send,
    timeoutMs: 20,
  });
}
const answer = (status: number, body: string) => client(async () => new Response(body, { status }));
const person = (id: number) => JSON.stringify({ permission: "admin", user: { id } });

describe("permissionOf", () => {
  it("AC1 gives the permission of the person", async () => {
    expect(await answer(200, person(7)).permissionOf("ana", 7)).toBe("admin");
  });

  it.each([
    ["a server error", 500, person(7)],
    ["no access", 403, person(7)],
    ["an unknown person", 404, "{}"],
    ["another person", 200, person(8)],
    ["a missing user", 200, '{"permission":"admin","user":null}'],
    ["text that is not JSON", 200, "<html>"],
  ])("AC4 rejects %s", async (_name, status, text) => {
    await expect(answer(status, text).permissionOf("ana", 7)).rejects.toThrow();
  });

  it("AC4 rejects when GitHub does not answer in time", async () => {
    const never = client(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    await expect(never.permissionOf("ana", 7)).rejects.toThrow(/timeout/i);
  });
});

describe("readFile", () => {
  it("AC1 gives undefined only when the file does not exist", async () => {
    expect(await answer(200, "version: 1").readFile("forge.yml", "abc")).toBe("version: 1");
    const without = client(async (url) =>
      String(url).endsWith("/contents/?ref=abc")
        ? new Response("[]")
        : new Response("{}", { status: 404 }),
    );
    expect(await without.readFile("forge.yml", "abc")).toBeUndefined();
    await expect(answer(500, "").readFile("forge.yml", "abc")).rejects.toThrow("answered 500");
  });
});

it("AC3 of #49 does not take a repo that it cannot read for one without the file", async () => {
  await expect(answer(404, "{}").readFile("forge.yml", "abc")).rejects.toThrow("answered 404");
});

it("AC2 of #49 refuses a token that cannot be in a header", () => {
  expect(tokenSchema.safeParse("ghs_Ab1.-_~+/=").success).toBe(true);
  for (const token of ["", "a\nb", "a b", "a\u0000", "é", "a\r"]) {
    expect(tokenSchema.safeParse(token).success).toBe(false);
  }
});

describe("branchTip", () => {
  const sha = "a".repeat(40);
  const ref = (name: string, type = "commit") =>
    JSON.stringify({ ref: `refs/heads/${name}`, object: { type, sha } });

  it("AC1 AC3 gives the newest commit, and undefined only when there is no such branch", async () => {
    const urls: unknown[] = [];
    const github = client(async (url) => {
      urls.push(url);
      return new Response(ref("release/1.x"));
    });
    expect(await github.branchTip("release/1.x")).toBe(sha);
    expect(urls).toEqual(["https://api.test/repos/o/r/git/ref/heads/release/1.x"]);
    expect(await answer(404, "{}").branchTip("x")).toBeUndefined();
    await expect(answer(500, ref("x")).branchTip("x")).rejects.toThrow("answered 500");
    await expect(answer(200, ref("x2")).branchTip("x")).rejects.toThrow("another branch");
    await expect(answer(200, ref("x", "tag")).branchTip("x")).rejects.toThrow();
  });
});

describe("comment", () => {
  it("AC2 sends the text as JSON", async () => {
    let sent: unknown;
    const github = client(async (url, init) => {
      sent = [url, init?.method, init?.body];
      return new Response("{}", { status: 201 });
    });
    await github.comment(6, 'a "b" $(c)');
    expect(sent).toEqual([
      "https://api.test/repos/o/r/issues/6/comments",
      "POST",
      JSON.stringify({ body: 'a "b" $(c)' }),
    ]);
  });

  it("AC2 rejects when the comment is not created", async () => {
    await expect(answer(403, "").comment(6, "x")).rejects.toThrow("answered 403");
  });
});

describe("the comments of a pull request", () => {
  const found = (id: number, user: object | null = { login: "ana" }) => ({ id, user, body: "x" });

  it("AC2 reads every page, also with an account that is gone", async () => {
    const urls: unknown[] = [];
    const github = client(async (url) => {
      urls.push(url);
      const first = Array.from({ length: 100 }, (_, i) => found(i + 1));
      return new Response(JSON.stringify(urls.length === 1 ? first : [found(101, null)]));
    });
    const comments = await github.listComments(41);
    expect(comments).toHaveLength(101);
    expect(comments[0]).toEqual({ id: 1, author: "ana", body: "x" });
    expect(comments[100]).toEqual({ id: 101, author: undefined, body: "x" });
    expect(urls).toEqual(
      [1, 2].map((n) => `https://api.test/repos/o/r/issues/41/comments?per_page=100&page=${n}`),
    );
    await expect(answer(500, "[]").listComments(41)).rejects.toThrow("answered 500");
  });

  it("AC2 updates a comment in its place", async () => {
    let sent: unknown;
    const github = client(async (url, init) => {
      sent = [init?.method, url, init?.body];
      return new Response("{}");
    });
    await github.updateComment(5, "new");
    expect(sent).toEqual([
      "PATCH",
      "https://api.test/repos/o/r/issues/comments/5",
      '{"body":"new"}',
    ]);
    await expect(answer(404, "").updateComment(5, "new")).rejects.toThrow("answered 404");
  });
});

describe("labels", () => {
  it("AC1 AC3 adds a label, and removes one that may be gone", async () => {
    const sent: unknown[] = [];
    let status = 200;
    const github = client(async (url, init) => {
      sent.push([init?.method, url, init?.body]);
      return new Response("[]", { status });
    });
    await github.addLabel(6, "forge:blocked");
    await github.removeLabel(6, "forge:blocked");
    status = 404;
    await github.removeLabel(6, "forge:blocked");
    await expect(github.addLabel(6, "x")).rejects.toThrow("answered 404");
    status = 403;
    await expect(github.removeLabel(6, "x")).rejects.toThrow("answered 403");
    expect(sent.slice(0, 2)).toEqual([
      ["POST", "https://api.test/repos/o/r/issues/6/labels", '{"labels":["forge:blocked"]}'],
      ["DELETE", "https://api.test/repos/o/r/issues/6/labels/forge%3Ablocked", undefined],
    ]);
  });
});

describe("pull requests", () => {
  const pull = (number: number, full_name: string, base = "main") => ({
    number,
    base: { ref: base },
    head: { ref: "forge/issue-8", repo: { full_name } },
  });

  it("AC1 AC2 finds every open PR of the branch, but not one from a fork", async () => {
    const urls: unknown[] = [];
    const github = client(async (url) => {
      urls.push(url);
      return new Response(
        JSON.stringify([pull(1, "x/r"), pull(2, "O/r"), pull(3, "o/r", "staging")]),
      );
    });
    expect(await github.openPullRequests("forge/issue-8")).toEqual([
      { number: 2, base: "main" },
      { number: 3, base: "staging" },
    ]);
    expect(urls).toEqual(["https://api.test/repos/o/r/pulls?state=open&head=o%3Aforge%2Fissue-8"]);
    expect(await answer(200, "[]").openPullRequests("forge/issue-8")).toEqual([]);
    await expect(answer(500, "[]").openPullRequests("x")).rejects.toThrow("answered 500");
  });

  it("AC1 opens the PR as a draft", async () => {
    const input = { title: "t", head: "forge/issue-8", base: "main", body: "Closes #8" };
    let sent: unknown;
    const github = client(async (url, init) => {
      sent = [url, init?.method, JSON.parse(String(init?.body))];
      return new Response(JSON.stringify(pull(3, "o/r")), { status: 201 });
    });
    expect(await github.createDraftPullRequest(input)).toBe(3);
    expect(sent).toEqual(["https://api.test/repos/o/r/pulls", "POST", { ...input, draft: true }]);
    await expect(answer(403, "").createDraftPullRequest(input)).rejects.toThrow("repo setting");
  });

  it("opens a normal PR that says it only where GitHub has no drafts", async () => {
    const input = { title: "t", head: "forge/issue-8", base: "main", body: "Closes #8" };
    const sent: Record<string, unknown>[] = [];
    const refuse = (message: string) =>
      client(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        return body.draft
          ? Response.json({ message }, { status: 422 })
          : Response.json(pull(3, "o/r"), { status: 201 });
      });
    const text = "Draft pull requests are not supported in this repository.";
    expect(await refuse(text).createDraftPullRequest(input)).toBe(3);
    expect(sent[1]).toEqual({
      ...input,
      body: expect.stringMatching(/^\*\*Review this before you merge it\.[\s\S]*\n\nCloses #8$/),
    });
    sent.length = 0;
    await expect(refuse("Validation Failed").createDraftPullRequest(input)).rejects.toThrow("422");
    expect(sent).toHaveLength(1);
  });
});

it("AC2 of #243 reads the comments of the last minutes, with who wrote them and when", async () => {
  const at = "2026-01-02T03:04:05Z";
  const urls: unknown[] = [];
  const dates = { created_at: at, updated_at: at };
  const github = client(async (url) => {
    urls.push(url);
    return new Response(
      JSON.stringify([
        { user: { id: 7 }, body: "x", ...dates },
        { user: null, body: null, ...dates },
      ]),
    );
  });
  const same = { createdAt: at, updatedAt: at };
  expect(await github.commentsBefore(6, at)).toEqual([
    { author: 7, body: "x", ...same },
    { author: undefined, body: "", ...same },
  ]);
  expect(urls).toEqual([
    "https://api.test/repos/o/r/issues/6/comments?since=2026-01-02T02:59:05.000Z&per_page=100&page=1",
  ]);
  await expect(answer(500, "[]").commentsBefore(6, at)).rejects.toThrow("answered 500");
});
