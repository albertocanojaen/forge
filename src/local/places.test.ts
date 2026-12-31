import { beforeEach, expect, it } from "vitest";
import { ExplainedError } from "../core/failure.js";
import { createApi } from "../github/api.js";
import type { Group } from "../github/starter.js";
import { createPlaces } from "./places.js";

const group: Group = { name: "Shop", repos: ["o/api", "o/web"], parallel: 2 };
let time: number;
let looks: number;
let ci: Set<string> | Error;
beforeEach(() => {
  [time, looks, ci] = [Date.parse("2026-12-30T10:00:00Z"), 0, new Set()];
});

/** GitHub with no paid runs this month. */
const quiet: typeof fetch = async (_address, init) =>
  Response.json(
    init?.method === "POST"
      ? {
          data: {
            repository: {
              issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
            },
          },
        }
      : { workflow_runs: [] },
  );
const places = (change: Partial<Group> = {}, usd = 0) =>
  createPlaces({
    api: createApi({ token: async () => "t", fetch: quiet }),
    groupOf: (repo) => {
      if (repo === "o/other") throw new ExplainedError("o/other is not in your list.");
      return { ...group, ...change };
    },
    working: async () => {
      looks++;
      if (ci instanceof Error) throw ci;
      return ci;
    },
    spent: () => ({ usd, whole: true }),
    now: () => time,
  });

it("AC1 of #261 runs in CI and here fill the same places of a workspace", async () => {
  ci = new Set(["o/web#4"]);
  const { blocked } = places();
  expect(await blocked("o/api", [])).toBeUndefined();
  // One of another workspace takes no place of this one.
  expect(await blocked("o/api", ["x/y"])).toBeUndefined();
  expect(await blocked("o/api", ["O/web"])).toContain("Shop has all of its 2 runs going on");
  expect(looks).toBe(1);
  time += 31_000;
  ci = new Set();
  expect(await blocked("o/api", ["o/web"])).toBeUndefined();
  expect(looks).toBe(2);
});

it("AC3 of #261 starts nothing when GitHub does not say how many runs go on", async () => {
  ci = new Error("GitHub does not answer.");
  const { blocked } = places();
  expect(await blocked("o/api", [])).toBe(
    "Nobody knows how many runs go on in CI, so nothing starts here. GitHub does not answer.",
  );
  // It asks again, and goes on when there is an answer.
  ci = new Set();
  expect(await blocked("o/api", [])).toBeUndefined();
});

it("AC3 of #261 starts nothing when the budget of the month is spent", async () => {
  expect(await places({ budget: 5 }, 4.99).blocked("o/api", [])).toBeUndefined();
  expect(await places({ budget: 5 }, 5).blocked("o/api", [])).toContain(
    "The budget of Shop for this month is spent: about $5.00 of $5.00.",
  );
});

it("AC4 of #261 a repo that is not on the page has no workspace that limits it", async () => {
  expect(await places().blocked("o/other", ["o/other"])).toBeUndefined();
  expect(looks).toBe(0);
});
