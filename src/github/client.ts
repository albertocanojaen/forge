import { z } from "zod";
import type { GateGitHub } from "../core/gate.js";

export type ClientOptions = {
  apiUrl: string;
  /** "owner/name" */
  repo: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const permissionSchema = z.object({
  permission: z.string(),
  user: z.object({ id: z.int() }),
});

export function createGitHubClient(options: ClientOptions): GateGitHub {
  const { apiUrl, repo, token, fetch: send = fetch, timeoutMs = 10_000 } = options;

  /** Gives the status and text, or rejects on a network error, a redirect or a timeout. */
  async function request(path: string, accept: string, body?: unknown) {
    const response = await send(`${apiUrl}/repos/${repo}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        "user-agent": "forge",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, text: await response.text() };
  }

  function expectStatus(actual: number, expected: number, action: string) {
    if (actual !== expected) {
      throw new Error(
        `GitHub answered ${actual} when Forge tried to ${action}. Check the token permissions of the job and run again.`,
      );
    }
  }

  const JSON_TYPE = "application/vnd.github+json";

  return {
    async permissionOf(login, userId) {
      const path = `collaborators/${encodeURIComponent(login)}/permission`;
      const { status, text } = await request(path, JSON_TYPE);
      expectStatus(status, 200, "check a permission");
      const { permission, user } = permissionSchema.parse(JSON.parse(text));
      if (user.id !== userId) {
        throw new Error("GitHub answered for another person. Add the label again.");
      }
      return permission;
    },

    async readFile(path, ref) {
      const { status, text } = await request(
        `contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
        "application/vnd.github.raw+json",
      );
      if (status === 404) return undefined;
      expectStatus(status, 200, `read ${path}`);
      return text;
    },

    async comment(issue, body) {
      const { status } = await request(`issues/${issue}/comments`, JSON_TYPE, { body });
      expectStatus(status, 201, "comment on the issue");
    },
  };
}
