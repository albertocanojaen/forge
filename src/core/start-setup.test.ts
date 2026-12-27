import { expect, it } from "vitest";
import { parseConfig, RUNTIMES, type StartSetup } from "./config.js";
import { type GateGitHub, runGate } from "./gate.js";
import { type StartComment, writeStartSetup } from "./start-setup.js";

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
  { file = "", text = "", permission = "write" } = {},
  github: Partial<GateGitHub> = {},
) {
  const body = `${text}\n\n## Acceptance criteria\n\n- AC1: Given a, when b, then c`;
  const result = await runGate({
    event: {
      ...{ action: "labeled", label: { name: "forge:ready" }, sender: { id: 7, login: "ana" } },
      issue: { number: 6, title: "x", body, updated_at: at },
    },
    ...{ baseSha: "0".repeat(40), defaultBranch: "main" },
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
