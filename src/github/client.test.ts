import { describe, expect, it } from "vitest";
import { createGitHubClient } from "./client.js";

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
    expect(await answer(404, "{}").readFile("forge.yml", "abc")).toBeUndefined();
    await expect(answer(500, "").readFile("forge.yml", "abc")).rejects.toThrow("answered 500");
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
