import { describe, expect, it } from "vitest";
import { type GateGitHub, runGate } from "./gate.js";

const baseSha = "0123456789abcdef0123456789abcdef01234567";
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
  const comments: string[] = [];
  const result = await runGate({
    event,
    baseSha,
    github: {
      permissionOf: async (login, id) => {
        calls.push(`permission ${login} ${id}`);
        return "write";
      },
      readFile: async (path, ref) => {
        calls.push(`read ${path} ${ref}`);
        return undefined;
      },
      comment: async (issue, text) => {
        comments.push(`#${issue} ${text}`);
      },
      ...github,
    },
  });
  return { result, calls, comments };
}

it.each(["admin", "write"])("AC1 gives the work item to a person with %s access", async (level) => {
  const { result, comments } = await gate(eventWith(), { permissionOf: async () => level });
  expect(result).toMatchObject({
    allowed: true,
    workItem: { issue: 6, criteria: [{ id: "AC1" }], baseSha },
  });
  expect(comments).toEqual([]);
});

it("AC1 checks the person who added the label and reads forge.yml from the base commit", async () => {
  const { calls } = await gate(eventWith({ user: { id: 1, login: "author" } }));
  expect(calls).toEqual(["permission ana 7", `read forge.yml ${baseSha}`]);
});

it.each(["read", "triage", "none", "", "WRITE", "constructor"])(
  'AC2 refuses the permission "%s" with a polite comment and reads nothing else',
  async (level) => {
    const { result, calls, comments } = await gate(eventWith({ body: null }), {
      permissionOf: async () => level,
    });
    expect(result.allowed).toBe(false);
    expect(calls).toEqual([]);
    expect(comments).toEqual([
      expect.stringMatching(/^#6 Thanks for your interest, @ana!.*only people with write access/),
    ]);
  },
);

it("AC3 refuses an issue without criteria and shows how to write them", async () => {
  const { result, comments } = await gate(eventWith({ body: "Just do it" }));
  expect(result.allowed).toBe(false);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("no acceptance criteria");
  expect(comments[0]).toContain("## Acceptance criteria\n\n- AC1: Given");
});

const fail = async () => {
  throw new Error("secret detail");
};

describe("AC4 the answer is no", () => {
  it("AC4 when the permission check fails, without the details in the comment", async () => {
    const { result, calls, comments } = await gate(eventWith(), { permissionOf: fail });
    expect(result.allowed).toBe(false);
    expect(calls).toEqual([]);
    expect(comments[0]).toContain("could not check if @ana has write access");
    expect(comments[0]).not.toContain("secret");
  });

  it("AC4 when forge.yml cannot be read", async () => {
    const { result, comments } = await gate(eventWith(), { readFile: fail });
    expect(result.allowed).toBe(false);
    expect(comments[0]).not.toContain("secret");
  });

  it("AC4 when forge.yml is not valid", async () => {
    const { result, comments } = await gate(eventWith(), { readFile: async () => "nope: 1" });
    expect(result.allowed).toBe(false);
    expect(comments[0]).toContain("nope: unknown key");
  });

  it("AC4 when the comment fails too", async () => {
    const { result } = await gate(eventWith(), { permissionOf: fail, comment: fail });
    expect(result).toMatchObject({ allowed: false, commentError: "secret detail" });
  });

  it.each([
    ["another label", eventWith({}, { label: { name: "bug" } })],
    ["another action", eventWith({}, { action: "unlabeled" })],
    ["no sender", eventWith({}, { sender: null })],
    ["a strange login", eventWith({}, { sender: { id: 7, login: "../../x" } })],
    ["no event", null],
  ])("AC4 for %s, without any call", async (_name, event) => {
    const { result, calls, comments } = await gate(event);
    expect(result.allowed).toBe(false);
    expect([...calls, ...comments]).toEqual([]);
  });
});
