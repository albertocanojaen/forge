import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeCosts } from "./core/cost.js";
import { readExport } from "./core/export.js";
import { type RunRecord, writeRecords } from "./core/run-record.js";
import { exportNumbers } from "./export.js";
import { createApi } from "./github/api.js";
import { insightsOf, readInsights } from "./github/insights.js";

const NOW = Date.parse("2026-03-01T00:00:00Z");
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-export-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const web = "https://github.com/o/r";
const issue = (number: number) => {
  const record: RunRecord = {
    ...{ run: number, attempt: 1, round: 1, job: "implement", status: "ok", ms: 60_000 },
    used: { runtime: "claude-code", model: "claude-haiku-5-5", effort: "low", tokens: null },
    ...{ usd: 0.1 * number, whole: number !== 2, proven: number % 2, criteria: 1 },
  };
  const { run, attempt, usd, whole } = record;
  const body = `SECRET comment\n\n${writeRecords([record])}\n\n${writeCosts([{ run, attempt, usd: usd ?? 0, whole }])}`;
  const nodes = [{ author: { login: "github-actions", __typename: "Bot" }, body }];
  return {
    ...{ number, title: "SECRET title", body: "SECRET body", url: `${web}/issues/${number}` },
    ...{ state: number === 7 ? "OPEN" : "CLOSED", createdAt: "2026-02-01T00:00:00Z" },
    ...{ comments: { nodes, totalCount: 1 }, timelineItems: { nodes: [] } },
    labels: { nodes: [{ name: "forge:ready" }, { name: number > 4 ? "bug" : "SECRET-label" }] },
  };
};
const api = createApi({
  token: async () => "t",
  fetch: async (url, init) => {
    if (String(url).includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
    const { query, variables } = JSON.parse(String(init?.body));
    if (variables.name === "gone") return Response.json({ data: { repository: null } });
    if (query.includes("issues(")) {
      const nodes = [1, 2, 3, 4, 5, 6, 7].map(issue);
      const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
      return Response.json({ data: { repository: { issues } } });
    }
    const names = [...query.matchAll(/(i\d+): pullRequests/g)].map(([, name]) => name);
    const pull = {
      ...{ number: 90, url: `${web}/pull/90`, state: "MERGED", isCrossRepository: false },
      ...{ mergedAt: "2026-02-04T00:00:00Z", comments: { nodes: [], totalCount: 0 } },
    };
    const repository = Object.fromEntries(
      names.map((name) => [name, { nodes: name === "i3" || name === "i7" ? [] : [pull] }]),
    );
    return Response.json({ data: { repository } });
  },
});
async function run(...args: string[]) {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const code = await exportNumbers({ args, folder, api, log, now: () => NOW });
  return { code, text: lines.join("\n") };
}
const read = (name = "forge-numbers.json") => readFileSync(join(folder, name), "utf8");

it("AC1 of #260 writes the period, repos, kinds, records and outcomes, and nothing else", async () => {
  expect((await run("o/a", "o/b", "O/A", "--days", "90")).code).toBe(0);
  expect(read()).not.toMatch(/secret|title|github-actions|https?:/i);
  const { stories, ...rest } = JSON.parse(read());
  expect(rest).toEqual({
    ...{ version: 1, from: "2025-12-01T00:00:00.000Z", to: "2026-03-01T00:00:00.000Z" },
    ...{ complete: true, repos: ["o/a", "o/b"] },
  });
  expect(stories).toHaveLength(14);
  for (const story of stories) {
    expect(Object.keys(story)).toEqual(["repo", "kind", "state", "costs", "records"]);
  }
  expect(stories[0]).toMatchObject({ kind: "unknown", state: "merged", costs: [{ usd: 0.1 }] });
});

it("AC2 of #260 gives the same summary as the page", async () => {
  const written = await run("o/a", "o/b");
  const { stories, complete } = readExport(read());
  const page = await readInsights(api, ["o/a", "o/b"], 30, NOW);
  expect(page.all.finished).toBeGreaterThan(5);
  expect(insightsOf(stories, complete)).toEqual(page);
  const again = await run("--read", "forge-numbers.json");
  expect(again.code).toBe(0);
  expect(again.text).toContain("o/a, o/b, from 2026-01-30 to 2026-03-01");
  expect(again.text).toContain(page.all.costOfMerged?.text);
  const [summary] = written.text.split("\n\nThe numbers are in");
  expect(again.text).toContain(summary);
});

it.each<[string, (file: Record<string, unknown>) => unknown, string]>([
  ["a newer version", (file) => ({ ...file, version: 2, more: 1 }), "Update Forge"],
  ["an unknown field", (file) => ({ ...file, note: 1 }), "a field that Forge does not know"],
  [
    "an unknown field in a story",
    (file) => ({ ...file, stories: [{ ...(file.stories as object[])[0], title: "x" }] }),
    "a field that Forge does not know, at stories.0",
  ],
  ["another JSON", () => ({ a: 1 }), "no version"],
  ["a story of no repo", (file) => ({ ...file, repos: ["o/a"] }), "a value that is not right"],
])("AC3 of #260 refuses %s, and says what to do", async (_, change, why) => {
  await run("o/a", "o/b");
  writeFileSync(join(folder, "other.json"), JSON.stringify(change(JSON.parse(read()))));
  const { code, text } = await run("--read", "other.json");
  expect(code).toBe(1);
  expect(text).toContain(why);
  expect(text).not.toContain("finished");
});

it("AC3 of #260 refuses a file that is not JSON or not there", async () => {
  writeFileSync(join(folder, "x.json"), "{");
  expect((await run("--read", "x.json")).text).toContain("is not JSON");
  expect((await run("--read", "y.json")).text).toContain("cannot read");
});

it("AC1 of #260 writes no file with a repo missing, and never over another file", async () => {
  expect((await run("o/a", "o/gone")).text).toContain("o/gone: ");
  expect(readdirSync(folder)).toEqual([]);
  writeFileSync(join(folder, "mine.json"), "mine");
  expect((await run("o/a", "--out", "mine.json")).text).toContain("is there already");
  expect(read("mine.json")).toBe("mine");
});

it.each([
  [[], "There is no repo"],
  [["shop"], "is not the name of a repo"],
  [["o/r", "--days", "0"], "whole number from 1 to 365"],
])("says how to use it for %j", async (args, why) => {
  const { code, text } = await run(...args);
  expect(code).toBe(1);
  expect(text).toContain(why);
  expect(text).toContain('Run "forge export OWNER/REPO"');
});
