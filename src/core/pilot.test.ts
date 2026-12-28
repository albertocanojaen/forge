import { expect, it } from "vitest";
import { compareTools, type PilotRun, summarizeWays, wayText } from "./pilot.js";
import type { RunRecord, Tools } from "./run-record.js";

const tools: Tools = { node: "24.0.0", manager: "npm@11.0.0", fingerprint: "a".repeat(64) };
const record = (change: Partial<RunRecord> = {}): RunRecord => ({
  ...{ run: 1, attempt: 1, round: 1, job: "implement", status: "ok", ms: 1, tools },
  used: { runtime: "claude-code", model: "m", effort: null, tokens: null },
  ...{ usd: 1, whole: true, proven: 2, criteria: 2 },
  ...change,
});
const used = (runtime: "copilot" | "opencode") => ({
  runtime,
  model: "m",
  effort: null,
  tokens: null,
});
const run = (change: Partial<PilotRun> = {}): PilotRun => ({
  ...{ way: "ci", story: "o/r#1", run: 1, attempt: 1, queueMs: 1_000, workMs: 60_000 },
  ...{ records: [record()], ...change },
});

it("AC1 of #251 counts runs, times, retries, costs and first rounds for each way", () => {
  const runs = [
    run(),
    run({ attempt: 2, queueMs: 3_000, workMs: 120_000, records: [record({ proven: 1 })] }),
    run({
      story: "o/r#2",
      run: 2,
      queueMs: 8_000,
      workMs: null,
      records: [record({ proven: null })],
    }),
    run({ way: "local", queueMs: 2_000 }),
    run({ way: "hybrid", queueMs: 4_000, records: [record({ proven: 0 }), record({ round: 2 })] }),
    run({ way: "hybrid", story: "o/r#3", queueMs: 5_000, records: [record()] }),
  ];
  const [ci, local, hybrid] = summarizeWays(runs);
  expect(ci).toMatchObject({ way: "ci", stories: 2, runs: 3, retries: 1, unknown: 0 });
  expect(ci?.queue).toEqual({ ms: 3_000, known: 3 });
  expect(ci?.work).toEqual({ ms: 90_000, known: 2 });
  expect(ci?.firstPass).toEqual({ proven: 1, of: 2 });
  expect(ci?.spent.usd).toEqual({ usd: 3, whole: true });
  expect(local).toMatchObject({ way: "local", runs: 1, retries: 0 });
  // The second round repaired it, so the first one did not go well.
  expect(hybrid).toMatchObject({ runs: 2, retries: 0, firstPass: { proven: 1, of: 2 } });
  expect(hybrid?.queue).toEqual({ ms: 4_500, known: 2 });
  expect(ci && wayText(ci)).toContain(
    "In CI: 3 runs of 2 stories, 1 retry\n  Waited: 3 s (median, known for 3 of 3)\n  Worked: 1 min 30 s (median, known for 2 of 3)\n  All proven in the first round: 1 of 2",
  );
});

it("AC2 of #251 names other tools, and says unknown for what is missing", () => {
  const other = { ...tools, node: "24.1.0", fingerprint: null };
  expect(compareTools(tools, other).map(({ name, same }) => [name, same])).toEqual([
    ...[
      ["Node", false],
      ["Package manager", true],
      ["Environment", null],
    ],
  ]);
  expect(
    compareTools(tools, undefined).every(({ ci, same }) => ci === "unknown" && same === null),
  ).toBe(true);
  const { tools: _, ...old } = record();
  const [ci] = summarizeWays([
    run(),
    run({ records: [record({ tools: other })] }),
    run({ records: [old] }),
  ]);
  expect(ci?.tools.map(({ name }) => name)).toEqual([
    "Node 24.0.0, npm@11.0.0, environment aaaaaaaaaaaa",
    "Node 24.1.0, npm@11.0.0, environment unknown",
    "unknown",
  ]);
});

it("AC3 of #251 never adds dollars, credits and steps together", () => {
  const records = [
    record({ usd: 0.5 }),
    record({ used: used("copilot"), usd: 0.2 }),
    record({ used: used("copilot"), usd: null, whole: false }),
    record({ used: used("opencode"), usd: 0.25, steps: 7 }),
  ];
  const [ci] = summarizeWays([run({ records })]);
  expect(ci?.spent).toEqual({
    ...{ usd: { usd: 0.75, whole: true }, credits: { usd: 20, whole: false } },
    steps: { count: 7, whole: true },
  });
  const text = ci && wayText(ci);
  expect(text).toContain("Dollars: about $0.75\n  AI credits: at least 20\n  Steps: 7");
  const [none] = summarizeWays([run({ records: [record({ used: used("opencode") })] })]);
  expect(none && wayText(none)).toContain("Steps: unknown");
});

it("AC1 of #251 does not take a missing record for a run without a cost", () => {
  const [ci] = summarizeWays([run({ records: [] }), run({ records: [], free: true })]);
  expect(ci).toMatchObject({ runs: 2, unknown: 1, spent: { usd: null } });
  expect(ci && wayText(ci)).toContain("Cost unknown: 1 time that an agent worked");
});
