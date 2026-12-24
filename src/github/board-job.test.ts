import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { boardJob } from "./board-job.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-board-test-"));
  writeFileSync(join(folder, "event.json"), '{ "issue": { "number": 9 } }');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const options = ["Todo", "In progress", "In Review", "Blocked"].map((name) => ({ id: name, name }));
const card = (id: string, project: object = {}) => ({
  id,
  project: {
    id: `p-${id}`,
    url: "https://x/1",
    closed: false,
    field: { id: "f", options },
    ...project,
  },
});

async function run(env: object, nodes: unknown[] = [card("a")], answer?: () => Response) {
  const lines: string[] = [];
  const moves: unknown[] = [];
  const send: typeof fetch = async (url, init) => {
    expect(url).toBe("https://api/graphql");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret-board");
    if (answer) return answer();
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.startsWith("query")) {
      expect(variables).toEqual({ owner: "o", name: "r", number: 9 });
      return Response.json({ data: { repository: { issue: { projectItems: { nodes } } } } });
    }
    moves.push(variables);
    return Response.json({ data: { updateProjectV2ItemFieldValue: { clientMutationId: null } } });
  };
  const environment = {
    FORGE_PROJECT_TOKEN: "secret-board",
    GITHUB_EVENT_PATH: join(folder, "event.json"),
    GITHUB_GRAPHQL_URL: "https://api/graphql",
    GITHUB_REPOSITORY: "o/r",
    ...env,
  };
  await boardJob({ environment, log: (line) => lines.push(line), fetch: send });
  expect(lines.join("\n")).not.toContain("secret-board");
  return { lines, moves };
}

it.each([
  ["starts", {}, "In progress"],
  ["waits for review", { FORGE_JOBS: "gate=success report=success" }, "In Review"],
  ["is blocked", { FORGE_JOBS: "gate=success implement=failure report=success" }, "Blocked"],
  ["has no proof", { FORGE_JOBS: "gate=success report=failure" }, "Blocked"],
])("AC1 of #21 moves the card when a run %s", async (_name, env, option) => {
  const { moves } = await run(env);
  expect(moves).toEqual([{ project: "p-a", item: "a", field: "f", option }]);
});

it("AC1 of #21 moves the card on every open project that has the column", async () => {
  const nodes = [
    null, // a project that the token cannot see
    card("a", { closed: true }),
    card("b", { field: { id: "f", options: [] } }),
    card("c", { field: {} }),
    card("d", { field: null }),
    card("e"),
  ];
  const { moves, lines } = await run({}, nodes);
  expect(moves).toEqual([expect.objectContaining({ item: "e" })]);
  expect(lines.filter((line) => line.includes('no option "In Progress"'))).toHaveLength(3);
  expect((await run({}, [])).lines[0]).toContain("on no open project");
});

it("AC2 of #21 says once that there is no token, and asks GitHub nothing", async () => {
  // An unset secret is an empty variable in GitHub Actions.
  const fail = () => {
    throw new Error("called");
  };
  const none = { FORGE_PROJECT_TOKEN: "" };
  const { lines } = await run(none, [], fail);
  expect(lines).toEqual([expect.stringContaining("FORGE_PROJECT_TOKEN is not set")]);
  const end = { ...none, FORGE_JOBS: "gate=success" };
  expect((await run(end, [], fail)).lines).toEqual([]);
});

it.each([
  ["an old token", () => new Response("{}", { status: 401 }), "GitHub answered 401"],
  ["no access", () => Response.json({ data: null, errors: [{}] }), "the token cannot do this"],
  ["no network", () => Promise.reject(new Error("offline")) as never, "offline"],
])("AC2 of #21 goes on after %s", async (_name, answer, text) => {
  expect((await run({}, [], answer)).lines).toEqual([expect.stringContaining(text)]);
});
