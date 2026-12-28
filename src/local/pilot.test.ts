import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeCosts } from "../core/cost.js";
import { advance, newExecution } from "../core/execution.js";
import { type RunRecord, writeRecords } from "../core/run-record.js";
import { parseWorkItem } from "../core/work-item.js";
import { createApi } from "../github/api.js";
import { type Entry, openJournal } from "./journal.js";
import { agentEnds, canRun, createProject, now } from "./local.fake.js";
import { localRuns } from "./pilot.js";

let project: ReturnType<typeof createProject>;
beforeEach(() => {
  project = createProject({
    "forge.yml": "agent: { max_usd: 2 }\napp: { install: npm ci, test: npm test }\n",
    "a.txt": "one\n",
  });
});
afterEach(() => project.remove());

const web = "https://github.com/o/r";
const record: RunRecord = {
  ...{ run: 70, attempt: 1, round: 1, job: "implement", status: "ok", ms: 60_000 },
  used: { runtime: "claude-code", model: "m", effort: null, tokens: null },
  ...{ usd: 0.4, whole: true, proven: 1, criteria: 1 },
};
/** A repo with one finished run in CI, and what was sent there. */
function gitHub() {
  const sent: string[] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (url, init) => {
      const path = String(url).replace("https://api.github.com/", "");
      const body = String(init?.body ?? "");
      sent.push(`${init?.method} ${path} ${/mutation/.test(body) ? "mutation" : ""}`.trim());
      if (path.includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
      if (path.includes("/actions/runs/70/attempts/1/jobs")) {
        const at = (second: number) => `2026-01-01T00:00:${second}Z`;
        const job = { conclusion: "success", run_attempt: 1 };
        const jobs = [
          { ...job, created_at: at(10), started_at: at(14), completed_at: at(20) },
          { ...job, created_at: at(20), started_at: at(21), completed_at: at(44) },
          {
            ...job,
            conclusion: "skipped",
            created_at: at(1),
            started_at: at(1),
            completed_at: at(1),
          },
        ];
        return Response.json({ jobs });
      }
      const { query } = JSON.parse(body);
      if (!query.includes("issues(")) {
        return Response.json({ data: { repository: { i1: { nodes: [] } } } });
      }
      const text = `x\n\n${writeRecords([record])}\n\n${writeCosts([{ run: 70, attempt: 1, usd: 0.4, whole: true }])}`;
      const nodes = [{ author: { login: "github-actions", __typename: "Bot" }, body: text }];
      const issue = {
        ...{ number: 1, title: "SECRET", body: "SECRET", url: `${web}/issues/1`, state: "OPEN" },
        ...{ createdAt: "2026-01-01T00:00:00Z", comments: { nodes, totalCount: 1 } },
        ...{ timelineItems: { nodes: [] }, labels: { nodes: [{ name: "forge:ready" }] } },
      };
      const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [issue] };
      return Response.json({ data: { repository: { issues } } });
    },
  });
  return { api, sent };
}

it("AC3 AC4 of #251 reads both places the same way, says where each ran, and only reads", async () => {
  const { lease } = project.previewed({ "a.txt": "ONE\n" });
  lease.record({ ...record, run: lease.run, usd: 0.1 });
  lease.release();
  const { api, sent } = gitHub();
  const { code, text } = await project.forge(["measure", "o/r"], "", { api });
  expect(code).toBe(0);
  expect(text).toContain(
    "In CI: 1 run of 1 story, 0 retries\n  Waited: 4 s (median, known for 1 of 1)\n  Worked: 30 s (median, known for 1 of 1)\n  All proven in the first round: 1 of 1\n  Dollars: about $0.40",
  );
  expect(text).toContain("On this computer: 1 run of 1 story");
  expect(text).toContain("Dollars: about $0.10");
  expect(text).not.toContain("SECRET");
  expect(sent.length).toBeGreaterThan(2);
  for (const one of sent) expect(one).toMatch(/^(GET \S+|POST graphql)$/);
});

it.each([[[]], [["not a repo"]], [["o/r", "--days", "0"]]])(
  "explains wrong words: %j",
  async (args) => {
    const { code, text } = await project.forge(["measure", ...args]);
    expect(code).toBe(2);
    expect(text).toContain("Usage: forge local");
  },
);

it("AC1 of #251 counts the time of work, and not that of waiting for a person", () => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const workItem = parseWorkItem({
    ...{ issue: 9, title: "x", baseSha: project.baseSha },
    body: "## Acceptance criteria\n\n- AC1: x",
  });
  const about = { repository: "o/r", mode: "local", runtime: "claude-code", run: start } as const;
  const entry = (...events: [Parameters<typeof advance>[1]["to"], number][]) =>
    ({
      execution: events.reduce(
        (all, [to, second], i) =>
          advance(all, { id: `${i}`, to, at: new Date(start + second * 1_000).toISOString() }),
        newExecution({ ...about, workItem }),
      ),
    }) as Entry;
  const read = (one: Entry, change: Partial<Entry> = {}) =>
    localRuns([{ ...one, ...change }], ["O/R"], start)[0];
  const done = entry(["implementing", 5], ["candidate", 65], ["verifying", 500], ["verified", 530]);
  expect(read(done)).toMatchObject({ way: "local", queueMs: 5_000, workMs: 90_000 });
  const verification = { run: 3, url: "https://example.com" };
  const publication = { commit: "c", pull: 2, verification };
  expect(read(done, { publication })?.way).toBe("hybrid");
  expect(read(entry(["implementing", 5], ["interrupted", 9_000]))?.workMs).toBeNull();
  expect(read(entry(["cancelled", 5]))).toBeUndefined();
  expect(localRuns([done], ["o/r"], start + 600_000)).toEqual([]);
  expect(localRuns([done], ["o/other"], start)).toEqual([]);
});

describe.skipIf(!canRun)("with a real worker", () => {
  it("AC4 of #251 writes down what the agent and the tests did, in the format of CI", async () => {
    await project.forge(["allow", "o/r"]);
    const agent = `require("node:fs").writeFileSync("a.txt", "ONE"); ${agentEnds(0.3)}`;
    const done = await project.forge(["preview", "o/r", "9"], agent);
    expect(done.text).toContain("no test ran on it yet");
    const [entry] = openJournal({ data: project.data, now }).runs();
    expect(entry?.records).toEqual([
      expect.objectContaining({
        ...{ run: entry?.execution.run, attempt: 1, round: 1, job: "implement", status: "ok" },
        ...{ usd: 0.3, whole: true, proven: null, criteria: 1 },
      }),
    ]);
  }, 30_000);
});
