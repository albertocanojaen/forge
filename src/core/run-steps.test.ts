import { expect, it } from "vitest";
import { type RunJob, stepsOf } from "./run-steps.js";

const NOW = Date.parse("2026-01-01T00:10:00Z");
const job = (
  name: string,
  conclusion: string | null = "success",
  status = "completed",
): RunJob => ({
  ...{ name, status, conclusion, html_url: `https://github.com/o/r/actions/runs/1/job/${name}` },
  started_at: "2026-01-01T00:08:00Z",
  completed_at: conclusion ? "2026-01-01T00:09:00Z" : null,
});
const short = (jobs: RunJob[]) => stepsOf(jobs, NOW).map(({ id, state }) => `${id} ${state}`);

it("shows what is done, what runs now and what comes, also from a repo that calls Forge", () => {
  const steps = stepsOf(
    [job("forge / build"), job("forge / gate"), job("forge / implement", null, "in_progress")],
    NOW,
  );
  expect(steps.map(({ name, state, seconds }) => [name, state, seconds])).toEqual([
    ["Prepare Forge", "done", 60],
    ["Check the story", "done", 60],
    ["Write the code", "running", 120],
    ["Update the pull request", "waiting", undefined],
    ["Run the tests", "waiting", undefined],
    ["Report the proof", "waiting", undefined],
  ]);
});

it("shows the later rounds in order, with the report at the end", () => {
  const first = ["build", "gate", "implement", "publish", "verify", "review", "judge"];
  const all = ["report", "verify2", "implement2", "publish2", ...first].map((name) => job(name));
  const steps = stepsOf([...all, job("implement3", "skipped")], NOW);
  expect(steps.map(({ id }) => id)).toEqual([
    ...first,
    ...["implement2", "publish2", "verify2", "report"],
  ]);
  expect(steps.at(-2)).toMatchObject({ round: 2, name: "Run the tests" });
});

it("promises nothing but the report after a problem", () => {
  const start = [job("build"), job("gate"), job("implement", "failure")];
  expect(short(start)).toEqual(["build done", "gate done", "implement failed", "report waiting"]);
  const skipped = [job("publish", "skipped"), job("verify", "skipped"), job("report")];
  expect(short([...start, ...skipped]).slice(2)).toEqual(["implement failed", "report done"]);
  expect(short([job("build", "cancelled")])).toEqual(["build cancelled", "report waiting"]);
});

it("leaves out jobs that are not of Forge", () => {
  expect(short([job("lint"), job("constructor")]).every((one) => one.endsWith("waiting"))).toBe(
    true,
  );
});
