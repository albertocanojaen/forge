import { describe, expect, it } from "vitest";
import { type GateGitHub, runGate } from "./gate.js";

const baseSha = "0123456789abcdef0123456789abcdef01234567";
const stagingSha = "f".repeat(40);
const body = "## Acceptance criteria\n\n- AC1: Given a, when b, then c";

const eventWith = (issue: object = {}, event: object = {}) => ({
  action: "labeled",
  label: { name: "forge:ready" },
  issue: { number: 6, title: "A title", body, ...issue },
  sender: { id: 7, login: "ana" },
  ...event,
});

async function gate(event: unknown, github: Partial<GateGitHub> = {}) {
  const calls: string[] = [];
  const result = await runGate({
    event,
    baseSha,
    defaultBranch: "main",
    github: {
      permissionOf: async (login, id) => {
        calls.push(`permission ${login} ${id}`);
        return "write";
      },
      readFile: async (path, ref) => {
        calls.push(`read ${path} ${ref}`);
        return undefined;
      },
      branchTip: async (branch) => {
        calls.push(`tip ${branch}`);
        return stagingSha;
      },
      openPullRequests: async (branch) => {
        calls.push(`pulls ${branch}`);
        return [];
      },
      openBlockers: async () => [],
      commentsBefore: async () => [],
      ...github,
    },
  });
  return { result, calls, reason: result.allowed ? "" : result.reason };
}

it.each(["admin", "write"])("AC1 gives the work item to a person with %s access", async (level) => {
  const { result } = await gate(eventWith(), { permissionOf: async () => level });
  expect(result).toMatchObject({
    allowed: true,
    workItem: { issue: 6, criteria: [{ id: "AC1" }], baseSha },
  });
});

it("goes on from the earlier work only after a message, and with an open pull request", async () => {
  const message = `**Message of 2026-01-02.** x\n\n> Make it green.\n\n${body}`;
  const on = async (text: string, pulls: { number: number; base: string }[]) =>
    (await gate(eventWith({ body: text }), { openPullRequests: async () => pulls })).result;
  const pull = { number: 1, base: "main" };
  expect(await on(message, [pull])).toMatchObject({ allowed: true, goOn: true });
  expect(await on(message, [])).toMatchObject({ allowed: true, goOn: false });
  expect(await on(body, [pull])).toMatchObject({ allowed: true, goOn: false });
});

it.each([
  [undefined, "claude-code"],
  ["agent: { runtime: copilot }", "copilot"],
])("AC5 takes the agent from forge.yml and not from the issue: %j", async (file, runtime) => {
  const event = eventWith({ body: "agent: x\nruntime: x\n## Acceptance criteria\n- AC1: x" });
  const { result } = await gate(event, { readFile: async () => file });
  expect(result).toMatchObject({ allowed: true, runtime });
});

it("AC5 takes the agent from the commit that the run works from, not from the default branch", async () => {
  const on = (main: string, staging: string) =>
    gate(eventWith(), files(`base_branch: staging\nagent: { runtime: ${main} }`, staging));
  const { result } = await on("claude-code", "agent: { runtime: copilot }");
  expect(result).toMatchObject({ baseBranch: "staging", runtime: "copilot" });
  expect((await on("copilot", "version: 1")).result).toMatchObject({ runtime: "claude-code" });
});

it("AC4 of #17 says if the forge.yml that the run works from asks for a review", async () => {
  const on = async (main: string, staging?: string) =>
    (await gate(eventWith(), files(main, staging))).result;
  expect(await on("version: 1")).toMatchObject({ review: false });
  expect(await on("review: true")).toMatchObject({ review: true });
  const main = "base_branch: staging\nreview: true";
  expect(await on(main, "version: 1")).toMatchObject({ review: false });
});

it("AC1 checks the person who added the label and reads forge.yml from the base commit", async () => {
  const { calls } = await gate(eventWith({ user: { id: 1, login: "author" } }));
  expect(calls).toEqual(["permission ana 7", `read forge.yml ${baseSha}`, "pulls forge/issue-6"]);
});

it.each(["read", "triage", "none", "", "WRITE", "constructor"])(
  'AC2 refuses the permission "%s" with a polite reason and reads nothing else',
  async (level) => {
    const { result, calls, reason } = await gate(eventWith({ body: null }), {
      permissionOf: async () => level,
    });
    expect(result.allowed).toBe(false);
    expect(calls).toEqual([]);
    expect(reason).toMatch(/^Thanks for your interest, @ana!.*only people with write access/);
  },
);

it("AC3 refuses an issue without criteria and shows how to write them", async () => {
  const { result, reason } = await gate(eventWith({ body: "Just do it" }));
  expect(result.allowed).toBe(false);
  expect(reason).toContain("no acceptance criteria");
  expect(reason).toContain("## Acceptance criteria\n\n- AC1: Given");
});

it("refuses an issue that waits for another one, also when a person added the label by hand", async () => {
  const asked: string[] = [];
  const text = `${body}\n\n## Blocked by\n\n- #4\n- #5`;
  const { result, calls, reason } = await gate(eventWith({ body: text }), {
    openBlockers: async (given) => {
      asked.push(given);
      return ["#4", "#5"];
    },
  });
  expect(result.allowed).toBe(false);
  expect(asked).toEqual([text]);
  expect(reason).toContain("waits for #4, #5. Finish that first");
  expect(calls).not.toContain("pulls forge/issue-6");
});

it("does not start when nobody can say if a blocker is done", async () => {
  const { result, reason } = await gate(eventWith(), { openBlockers: fail });
  expect(result.allowed).toBe(false);
  expect(reason).toContain("could not check what this issue waits for");
  expect(reason).not.toContain("secret");
});

const fail = async () => {
  throw new Error("secret detail");
};

describe("AC4 the answer is no", () => {
  it("AC4 when the permission check fails, without the details in the reason", async () => {
    const { result, calls, reason } = await gate(eventWith(), { permissionOf: fail });
    expect(result.allowed).toBe(false);
    expect(calls).toEqual([]);
    expect(reason).toContain("could not check if @ana has write access");
    expect(reason).not.toContain("secret");
  });

  it("AC4 when forge.yml cannot be read", async () => {
    const { result, reason } = await gate(eventWith(), { readFile: fail });
    expect(result.allowed).toBe(false);
    expect(reason).not.toContain("secret");
  });

  it("AC4 when forge.yml is not valid", async () => {
    const { result, reason } = await gate(eventWith(), { readFile: async () => "nope: 1" });
    expect(result.allowed).toBe(false);
    expect(reason).toContain("nope: unknown key");
  });

  it.each([
    ["another label", eventWith({}, { label: { name: "bug" } })],
    ["another action", eventWith({}, { action: "unlabeled" })],
    ["no sender", eventWith({}, { sender: null })],
    ["a strange login", eventWith({}, { sender: { id: 7, login: "../../x" } })],
    ["no event", null],
  ])("AC4 for %s, without any call", async (_name, event) => {
    const { result, calls } = await gate(event);
    expect(result.allowed).toBe(false);
    expect(calls).toEqual([]);
  });
});

/** The `forge.yml` of the default branch and of the newest commit of staging. */
const files = (main: string, staging?: string): Partial<GateGitHub> => ({
  readFile: async (_path, ref) => (ref === baseSha ? main : staging),
});

describe("the base branch", () => {
  it("AC1 AC2 AC5 is the one of the default branch, at one commit, whatever others say", async () => {
    const evil = "base_branch: evil";
    const { result, calls } = await gate(
      eventWith({ title: evil, body: `${evil}\n\n## Base branch\nevil\n\n${body}\n${evil}` }),
      files("base_branch: staging", evil),
    );
    expect(result).toMatchObject({
      allowed: true,
      baseBranch: "staging",
      workItem: { baseSha: stagingSha },
    });
    expect(calls).toEqual(["permission ana 7", "tip staging", "pulls forge/issue-6"]);
  });

  it.each(["", "base_branch: main"])(
    'AC4 is the commit of the event for the config "%s"',
    async (config) => {
      const { result, calls } = await gate(eventWith(), files(config));
      expect(result).toMatchObject({ baseBranch: "main", workItem: { baseSha } });
      expect(calls).toEqual(["permission ana 7", "pulls forge/issue-6"]);
    },
  );

  it.each<[string, Partial<GateGitHub>, string]>([
    ["does not exist", { branchTip: async () => undefined }, "`staging` of `base_branch`"],
    ["cannot be looked up", { branchTip: fail }, "could not read `forge.yml`"],
    ["has no forge.yml", files("base_branch: staging"), "`staging` has no `forge.yml`"],
    ["has a bad forge.yml", files("base_branch: staging", "a: 1"), "`staging`: forge.yml is not"],
    ["is not a valid name", files('base_branch: "--x"'), "- base_branch: use the plain name"],
  ])("AC3 says why when it %s", async (_name, github, text) => {
    const { result, reason } = await gate(eventWith(), {
      ...files("base_branch: staging", ""),
      ...github,
    });
    expect(result.allowed).toBe(false);
    expect(reason).toContain(text);
    expect(reason).not.toContain("secret");
  });
});

describe("the open pull requests of the issue", () => {
  const toMain = { number: 40, base: "main" };
  const toStaging = { number: 41, base: "staging" };
  const withPulls = (config: string, ...pulls: (typeof toMain)[]) =>
    gate(eventWith(), { ...files(config, ""), openPullRequests: async () => pulls });

  it.each([
    ["", toStaging, "#41 of `forge/issue-6` goes to `staging`, but this run works from `main`"],
    ["base_branch: staging", toMain, "#40 of `forge/issue-6` goes to `main`, but this run works"],
  ])("AC1 stops for a PR to another base with the config '%s'", async (config, pull, text) => {
    const { result, reason } = await withPulls(config, pull);
    expect(result.allowed).toBe(false);
    expect(reason).toContain(text);
  });

  it("AC2 stops for two PRs, also when one of them fits", async () => {
    const { result, reason } = await withPulls("", toMain, toStaging);
    expect(result.allowed).toBe(false);
    expect(reason).toContain("more than one open pull request: #40 to `main`, #41 to `staging`");
  });

  it("AC1 goes on with one PR to the same base", async () => {
    expect((await withPulls("base_branch: staging", toStaging)).result.allowed).toBe(true);
  });

  it("AC1 stops when GitHub does not answer, without the details", async () => {
    const { result, reason } = await gate(eventWith(), { openPullRequests: fail });
    expect(result.allowed).toBe(false);
    expect(reason).toContain("could not look for open pull requests");
    expect(reason).not.toContain("secret");
  });
});

it("AC3 of #230 gives a story the same budget when the reviewer has its own model", async () => {
  const on = async (review: string) =>
    (await gate(eventWith(), files(`agent: { max_usd: 3 }\nreview: ${review}`))).result;
  expect(await on("true")).toMatchObject({ review: true, budget: 6 });
  expect(await on("{ model: claude-opus-5-6 }")).toMatchObject({ review: true, budget: 6 });
  expect(await on("false")).toMatchObject({ review: false, budget: 3 });
});

it("AC1 AC4 of #231 says if the later rounds have a stronger setup, with the same budget", async () => {
  const on = async (config: string) => (await gate(eventWith(), files(config))).result;
  expect(await on("version: 1")).toMatchObject({ stronger: false, budget: 5 });
  const stronger = "later_rounds: { model: claude-opus-5-6 }";
  expect(await on(stronger)).toMatchObject({ stronger: true, budget: 5 });
});
