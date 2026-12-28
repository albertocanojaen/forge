import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import { openJournal } from "./journal.js";
import { agentEnds, canRun, createProject, now, run } from "./local.fake.js";
import { localProof, readEvidence } from "./proof.js";
import { reconcile } from "./recovery.js";
import { readReview } from "./review.js";
import { workspaceOf } from "./workspace.js";

const files = {
  "forge.yml": JSON.stringify({
    ...{ agent: { max_usd: 2 }, review: true },
    app: { install: "npm ci", test: "npm test" },
  }),
  "a.txt": "one\n",
};
let project: ReturnType<typeof createProject>;
let id: number;
beforeEach(async () => {
  project = createProject(files);
  await project.forge(["allow", "o/r"]);
  id = project.verified({ "a.txt": "ONE\n" }).execution.run;
});
afterEach(() => project.remove());

const journal = () => openJournal({ data: project.data, now });
const entry = () => {
  const found = journal().read(id);
  if (!found) throw new Error("no such run");
  return found;
};
const workspace = () => workspaceOf(project.data, entry().execution);
const patch = () => readFileSync(join(workspace().results, "changes.patch"), "utf8");
/** The reviewer. It fails when it finds more than it may know, or could do more than read. */
const reviewer = (verdict: string, usd = 0.2) => `const fs = require("node:fs");
const seen = fs.readdirSync(".").sort().join();
if (seen !== "changes.diff,criteria.json,screenshots,test-results.json") process.exit(1);
if (!process.argv.includes("Read,Glob,Grep")) process.exit(2);
if (!fs.readFileSync("changes.diff", "utf8").includes("+ONE")) process.exit(3);
if (/Done\\./.test(fs.readFileSync(0, "utf8"))) process.exit(4);
const verdicts = [{ id: "AC1", verdict: "${verdict}", reason: "The test checks nothing" }];
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false,
  total_cost_usd: ${usd}, result: JSON.stringify({ verdicts }) }));`;
const command = (name: string, agent = "", ...more: string[]) =>
  project.forge([name, String(id), ...more], agent);

describe.skipIf(!canRun)("with a real worker", () => {
  it("AC1 of #250 has no complete verdict without a review of exactly this patch", async () => {
    const before = await command("show");
    expect(before.code).toBe(1);
    expect(before.text).toContain("✅ proven");
    expect(before.text).toContain("There is no review.");

    const old = patch();
    const done = await command("review", reviewer("accepted"));
    expect(done.asked).toEqual(["Let a second agent judge the patch, for at most $4.90?"]);
    expect(done.text).toContain("✅ accepted  AC1 The test checks nothing");
    expect(done.code).toBe(0);
    expect(entry().budget).toEqual({ limit: 5, spent: expect.closeTo(0.3), whole: true });
    expect(patch()).toBe(old);
    expect(readdirSync(workspace().root).sort()).toEqual(["base.git", "checkout", "results"]);
    expect((await command("show")).code).toBe(0);
    expect((await command("review", reviewer("accepted"))).text).toContain("has a review");

    // The same words about another patch or other results do not count.
    const file = join(workspace().results, "verify-1/review.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    for (const change of [{ patch: "0".repeat(64) }, { results: "0".repeat(64) }]) {
      writeFileSync(file, JSON.stringify({ ...saved, ...change }));
      expect((await command("show")).text).toContain("There is no review.");
    }
  }, 30_000);

  it("AC1 of #250 a reviewer that fails gives no review, and the run can go on", async () => {
    const { code, text } = await command("review", "process.exit(1);");
    expect(code).toBe(1);
    expect(text).toContain("There is no review.");
    expect(stateOf(entry().execution)).toBe("verified");
    // Nobody knows what it cost, so nothing more is spent.
    expect(entry().budget.whole).toBe(false);
    expect((await command("review", reviewer("accepted"))).text).toContain(
      "nobody knows what is left",
    );
  }, 30_000);

  it("AC2 of #250 goes on from the earlier work, within what is left, and starts the proof again", async () => {
    await command("review", reviewer("not_accepted", 1.3));
    const first = localProof(workspace(), entry().execution);
    expect(first.missing).toEqual(["The reviewer did not accept AC1."]);

    const agent = `const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
if (fs.readFileSync("a.txt", "utf8") !== "ONE\\n") process.exit(1);
if (!prompt.includes("The reviewer did not accept AC1: The test checks nothing")) process.exit(2);
if (!prompt.includes("Use the blue button")) process.exit(3);
const most = Number(process.argv[process.argv.indexOf("--max-budget-usd") + 1]);
if (!(most > 1.7 && most < 1.81)) process.exit(4);
fs.writeFileSync("b.txt", "fixed\\n");
${agentEnds(0.4)}`;
    const next = await command("revise", agent, "Use", "the blue button");
    expect(next.text).toContain("The patch is ready, and no test ran on it yet.");
    expect(next.asked).toEqual([expect.stringContaining("for at most $1.80? The proof of now")]);
    expect(patch()).toContain("+ONE");
    expect(patch()).toContain("+fixed");
    const { execution, budget } = entry();
    expect([stateOf(execution), execution.round]).toEqual(["candidate", 2]);
    expect(budget.spent).toBeCloseTo(1.8);

    // Nothing of the round before counts, so neither a review nor a yes from then can publish this.
    const publish = await command("publish");
    expect(publish.text).toContain('is "candidate"');
    expect(readEvidence(workspace(), execution).evidence).toBeUndefined();
    expect(readReview(workspace(), execution)?.result).toEqual({ problem: "no_review" });
  }, 30_000);

  it("AC2 of #250 starts nothing after a no, or when the issue changed", async () => {
    const no = await project.forge(["revise", String(id), "More"], "", { ask: async () => false });
    expect(no.text).toContain("Nothing started.");
    const other = project.gitHub("- AC1: Something else.").github;
    const changed = await project.forge(["revise", String(id), "More"], "", {
      github: async () => other,
    });
    expect(changed.text).toContain("changed after this run started");
    expect(entry().execution.round).toBe(1);
  });

  it("AC3 of #250 starts no agent after the last round, and still says what is open", async () => {
    const change = (text: string) =>
      `require("node:fs").writeFileSync("b.txt", "${text}"); ${agentEnds(0.1)}`;
    for (const text of ["two", "three"]) {
      expect((await command("revise", change(text), "Change it")).code).toBe(0);
      project.pass(id);
    }
    expect(entry().execution.round).toBe(3);
    await command("review", reviewer("not_accepted", 0.1));
    const { events } = entry().execution;
    const { code, text, asked } = await command("revise", change("four"));
    expect([code, asked]).toEqual([1, []]);
    expect(text).toContain("The reviewer did not accept AC1");
    expect(text).toContain("had its 3 rounds");
    expect(entry().execution.events).toEqual(events);
    expect((await command("show")).text).toContain("❌ not accepted  AC1");
  }, 60_000);
});

it.each([
  [4.8, true, "$0.20 of $5 is left"],
  [1, false, "nobody knows what this run cost"],
])(
  "AC3 of #250 starts no agent when %d of 5 dollars are spent (known: %s)",
  async (usd, known, why) => {
    const lease = journal().resume(id);
    lease.spend(usd - 0.1);
    if (!known) lease.spend(undefined);
    lease.release();
    const { code, text, asked } = await command("revise", "process.exit(9);", "Change it");
    expect([code, asked]).toEqual([1, []]);
    expect(text).toContain("A person asks for this: Change it");
    expect(text).toContain(why);
    expect(stateOf(entry().execution)).toBe("verified");
    expect(existsSync(join(workspace().results, "before"))).toBe(false);
  },
);

it("AC1 of #250 a review that a stop of the computer ended costs an unknown sum, and none is there", async () => {
  const lease = journal().resume(id);
  lease.enter("reviewing");
  const dead = openJournal({ data: project.data, now, isAlive: () => false });
  await reconcile({ run, journal: dead });
  expect(stateOf(entry().execution)).toBe("verified");
  expect(entry().budget.whole).toBe(false);
  expect(localProof(workspace(), entry().execution).missing.join()).toContain(
    "There is no review.",
  );
});
