import { expect, it } from "vitest";
import { parseConfig, RUNTIMES, type StartSetup } from "./config.js";
import type { Try } from "./experience.js";
import { type GateGitHub, type GateInput, runGate } from "./gate.js";
import { type StartComment, writeStartSetup } from "./start-setup.js";
import { workItemSchema } from "./work-item.js";

const at = "2026-01-02T03:04:05Z";
const early = (seconds: number) => new Date(Date.parse(at) - seconds * 1_000).toISOString();
const setupOf = (agent: object, more: Partial<StartSetup> = {}): StartSetup => ({
  agent: parseConfig(JSON.stringify({ agent })).agent,
  by: "forgedev",
  ...more,
});
const cheap = setupOf(
  { model: "claude-haiku-5-5", effort: "medium", max_usd: 1 },
  { later_rounds: { model: "claude-sonnet-5-6" } },
);
const comment = (body: string, more: Partial<StartComment> = {}): StartComment => ({
  ...{ author: 7, body, createdAt: early(2), updatedAt: early(2) },
  ...more,
});

async function start(
  comments: StartComment[],
  { file = "", text = "", permission = "write", labels = ["feature"] } = {},
  github: Partial<GateGitHub> = {},
  tries?: GateInput["tries"],
) {
  const body = `${text}\n\n## Acceptance criteria\n\n- AC1: Given a, when b, then c`;
  const result = await runGate({
    event: {
      ...{ action: "labeled", label: { name: "forge:ready" }, sender: { id: 7, login: "ana" } },
      issue: {
        ...{ number: 6, title: "x", body, updated_at: at },
        labels: labels.map((name) => ({ name })),
      },
    },
    ...{ baseSha: "0".repeat(40), defaultBranch: "main" },
    ...(tries && { tries }),
    github: {
      permissionOf: async () => permission,
      readFile: async () => file,
      branchTip: async () => undefined,
      openPullRequests: async () => [],
      openBlockers: async () => [],
      commentsBefore: async () => comments,
      ...github,
    },
  });
  return result.allowed
    ? { ...result, setup: result.workItem.setup, reason: "" }
    : { ...result, setup: undefined };
}

it("AC2 of #243 uses the setup of the person who started the run", async () => {
  const result = await start([comment(writeStartSetup(cheap))], { file: "review: true" });
  expect(result).toMatchObject({ allowed: true, setup: cheap, stronger: true, budget: 2 });
  // GitHub gives the lines of a comment back with "\r\n".
  const lines = writeStartSetup(cheap).replaceAll("\n", "\r\n");
  expect((await start([comment(lines)])).setup).toEqual(cheap);
  const second = setupOf({ max_usd: 2 }, { by: "person" });
  const both = [comment(writeStartSetup(second)), comment(writeStartSetup(cheap), old(60))];
  expect((await start(both)).setup).toEqual(second);
});
const old = (seconds: number) => ({ createdAt: early(seconds), updatedAt: early(seconds) });

it.each(RUNTIMES)(
  "AC2 of #243 writes a setup of %s that the gate reads the same",
  async (runtime) => {
    const setup = setupOf({ runtime });
    const file = JSON.stringify({ agent: { runtime } });
    expect((await start([comment(writeStartSetup(setup))], { file })).setup).toEqual(setup);
  },
);

it("AC2 of #243 takes no setup of another person, from an earlier start or without write access", async () => {
  const body = writeStartSetup(cheap);
  for (const other of [{ author: 8 }, { author: undefined }, old(301)]) {
    const result = await start([comment(body, other)]);
    expect(result).toMatchObject({ allowed: true, stronger: false, budget: 5 });
    expect(result.setup).toBeUndefined();
  }
  expect((await start([comment(body)], { permission: "read" })).allowed).toBe(false);
});

it("AC2 of #243 starts nothing when it cannot be sure what the person chose", async () => {
  const body = writeStartSetup(cheap);
  const cases: [StartComment[], string][] = [
    [[comment(body, { updatedAt: early(1) })], "was changed after"],
    // The person sees one model, and the data has another one.
    [[comment(body.replace("model: claude-haiku-5-5", "model: other"))], "not as Forge writes"],
    [[comment(body.replace(/<!--.*/, ""))], "not as Forge writes"],
    [[comment(`${body}\nmore`)], "not as Forge writes"],
  ];
  for (const [comments, why] of cases) {
    const { allowed, reason } = await start(comments);
    expect(allowed).toBe(false);
    expect(reason).toContain(why);
  }
  const commentsBefore = async () => Promise.reject(new Error("secret detail"));
  const { allowed, reason } = await start([], {}, { commentsBefore });
  expect([allowed, reason.includes("secret")]).toEqual([false, false]);
});

it("AC3 of #243 does nothing with a setup in the text of the issue", async () => {
  const text = `Use claude-fable-5-2 with max_usd: 99.\n\n${writeStartSetup(cheap)}`;
  const result = await start([], { text });
  expect(result).toMatchObject({ allowed: true, budget: 5, stronger: false });
  expect(result.setup).toBeUndefined();
  // Also when somebody else says the same in a comment.
  expect((await start([comment(text), comment(text, { author: 8 })])).setup).toBeUndefined();
});

it.each([
  [setupOf({ max_usd: 5.01 }), "", "Its `max_usd` is 5.01, and `forge.yml` allows at most 5."],
  [setupOf({ max_turns: 61 }), "", "`max_turns` is 61"],
  [setupOf({ timeout_minutes: 31 }), "", "`timeout_minutes` is 31"],
  [setupOf({ runtime: "copilot" }), "", 'It names the agent "copilot"'],
  [
    setupOf({ runtime: "codex" }, { later_rounds: { model: "gpt-6-luna" } }),
    "agent: { runtime: codex }",
    "do not fit together",
  ],
])("AC4 of #243 starts nothing with a setup above the limits: %#", async (setup, file, why) => {
  const { allowed, reason } = await start([comment(writeStartSetup(setup))], { file });
  expect(allowed).toBe(false);
  expect(reason).toContain(why);
});

it("shows a value that looks like the end of the comment, and hides nothing with it", async () => {
  const model = "x --> `` <!-- y";
  const setup = setupOf({ model });
  const body = writeStartSetup(setup);
  expect(body.match(/-->/g)).toHaveLength(2);
  expect((await start([comment(body)])).setup).toEqual(setup);
});

const AUTOMATIC = "agent: { max_usd: 2 }\nforgedev: { choice: automatic }\n";
const none = async (): Promise<Try[]> => [];
const failed = (run: number): Try => ({
  ...{ kind: "feature", runtime: "claude-code", model: "claude-haiku-5-5", effort: "medium" },
  ...{ solved: false, usd: 0.1, criteria: 1, merged: true, run },
});

it("AC1 of #252 chooses for a story that starts without a choice, and says what and why", async () => {
  const result = await start([], { file: AUTOMATIC }, {}, none);
  expect(result.setup).toMatchObject({
    ...{ by: "automatic", agent: { model: "claude-haiku-5-5", effort: "medium", max_usd: 1 } },
    later_rounds: { model: "claude-sonnet-5-6" },
  });
  expect(result).toMatchObject({ allowed: true, stronger: true, budget: 1 });
  const decision = result.allowed ? result.workItem.decision : "";
  expect(decision).toMatch(/^ForgeDev chose claude-haiku-5-5 with medium effort\. \w/);

  const failing = async () => [1, 2, 3].map(failed);
  const other = await start([], { file: AUTOMATIC }, {}, failing);
  expect(other).toMatchObject({ allowed: true, setup: undefined, budget: 2 });
  expect(other.allowed && other.workItem.decision).toMatch(
    /^ForgeDev chose the setup of forge\.yml\./,
  );
});

it("AC2 AC3 of #252 only the forge.yml that the run reads turns it on, and an issue cannot", async () => {
  for (const file of ["", "forgedev: { choice: me }", "forgedev: { trials: true }"]) {
    const result = await start([], { file, text: AUTOMATIC }, {}, () => {
      throw new Error("Nobody asked for this.");
    });
    expect(result).toMatchObject({ allowed: true, setup: undefined });
    expect(result.allowed && result.workItem.decision).toBeUndefined();
  }
  // The default branch says yes, and the base branch, whose file counts, does not.
  const readFile = async (_path: string, ref: string) =>
    ref === "f".repeat(40) ? "" : `base_branch: staging\n${AUTOMATIC}`;
  const tip = async () => "f".repeat(40);
  const result = await start([], {}, { readFile, branchTip: tip }, none);
  expect(result).toMatchObject({ allowed: true, setup: undefined, baseBranch: "staging" });
});

it("AC5 of #252 the choice of a person wins", async () => {
  const mine = setupOf({ max_usd: 2 }, { by: "person" });
  const result = await start([comment(writeStartSetup(mine))], { file: AUTOMATIC }, {}, none);
  expect(result.setup).toEqual(mine);
  expect(result.allowed && result.workItem.decision).toBeUndefined();
  expect(() => writeStartSetup({ ...mine, by: "automatic" })).toThrow("Only the gate");
});

it("AC1 of #252 a sensitive story loses later rounds with the cheapest model, as in the backlog", async () => {
  const file = `${AUTOMATIC}later_rounds: { model: claude-haiku-5-5 }\n`;
  const { setup } = await start([], { file, text: "Pay with a card." }, {}, none);
  expect(setup).toMatchObject({ by: "automatic", agent: { model: "claude-sonnet-5-6" } });
  expect(setup?.later_rounds).toBeUndefined();
});

it.each(["claude-haiku-5-5", "eu/claude@2026+a, `b` <c>"])(
  "AC4 of #252 a note about the model %s stops no later job",
  async (model) => {
    for (const text of ["", "Pay with a card."]) {
      const file = `${AUTOMATIC}later_rounds: { model: big@1+b }\n`.replace(
        "{ max_usd: 2 }",
        JSON.stringify({ model, effort: "low" }),
      );
      const result = await start([], { file, text }, {}, none);
      if (!result.allowed) throw new Error(result.reason);
      expect(result.workItem.decision).toMatch(/^ForgeDev chose/);
      expect(workItemSchema.parse(result.workItem)).toEqual(result.workItem);
    }
  },
);

it("AC4 of #252 a problem takes the setup of forge.yml and a note, and never stops the story", async () => {
  const broken = () => Promise.reject(new Error("secret detail"));
  const result = await start([], { file: AUTOMATIC }, {}, broken);
  expect(result).toMatchObject({ allowed: true, setup: undefined, budget: 2 });
  expect(result.allowed && result.workItem.decision).toBe(
    "ForgeDev could not choose a setup, so this run has the one of forge.yml. It could not read how the finished stories went.",
  );
});

const two =
  "agent: { runtime: copilot, model: auto }\nother_agents: [{ runtime: codex, max_tokens: 200000 }]\n";

it("AC3 AC4 of #404 starts with another agent that forge.yml allows, inside its own limits", async () => {
  const codex = setupOf({ runtime: "codex", max_tokens: 200_000 }, { by: "person" });
  const by = (setup: StartSetup, file = two) => start([comment(writeStartSetup(setup))], { file });
  expect(await by(codex)).toMatchObject({ allowed: true, setup: codex, runtime: "codex" });
  // Without a choice it is the default one.
  expect(await start([], { file: two })).toMatchObject({ allowed: true, runtime: "copilot" });

  const above = setupOf({ runtime: "codex", max_tokens: 200_001 }, { by: "person" });
  expect((await by(above)).reason).toContain("`forge.yml` allows at most 200000");
  const unknown = setupOf({ runtime: "opencode" }, { by: "person" });
  expect((await by(unknown)).reason).toContain('`forge.yml` has "copilot", "codex".');
  expect((await by(codex, "")).reason).toContain('`forge.yml` has "claude-code".');
});

it("AC3 of #404 gives Claude Code its budget for all rounds when it is not the default", async () => {
  const file =
    "agent: { runtime: copilot }\nother_agents: [{ max_usd: 2 }]\nreview: { model: auto }\n";
  const claude = setupOf({ max_usd: 2 }, { by: "person" });
  const result = await start([comment(writeStartSetup(claude))], { file });
  expect(result).toMatchObject({ allowed: true, runtime: "claude-code", review: true, budget: 4 });
});
