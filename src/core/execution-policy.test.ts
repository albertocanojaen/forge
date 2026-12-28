import { expect, it } from "vitest";
import { ConfigError, parseConfig, RUNTIMES } from "./config.js";
import { type Grant, grantSchema, type PolicyInput, resolveMode } from "./execution-policy.js";

const agentOf = (text: string) => parseConfig(`agent: ${text}`).agent;
const claude = agentOf("{ max_usd: 2 }");
const grant: Grant = {
  ...{ repo: "o/r", modes: ["local"], max_usd: 2, since: "2026-12-28T10:00:00Z" },
};
const resolve = (change: Partial<PolicyInput> = {}) =>
  resolveMode({ repo: "o/r", wanted: "local", agent: claude, grants: [grant], ...change });

it.each(RUNTIMES)("AC1 of #220 without a choice of the person, %s runs in CI", (runtime) => {
  const agent = agentOf(`{ runtime: ${runtime} }`);
  const ci = { allowed: true, mode: "ci", runtime };
  expect(resolve({ wanted: undefined, agent })).toEqual(ci);
  // Also when this computer could do it, and when it could not.
  expect(resolve({ wanted: undefined, agent, grants: [] })).toEqual(ci);
  expect(resolve({ wanted: undefined, agent, unavailable: "x" })).toEqual(ci);
});

it("AC2 of #220 passes only what a person allowed here, with an agent that works here", () => {
  expect(resolve()).toEqual({ allowed: true, mode: "local", runtime: "claude-code" });
  expect(resolve({ repo: "O/R" })).toMatchObject({ allowed: true });
  for (const change of [
    { grants: [] },
    { repo: "o/other" },
    { grants: [{ ...grant, modes: [] }] },
    { grants: [{ ...grant, modes: ["ci" as const] }] },
  ]) {
    expect(resolve(change)).toMatchObject({ allowed: false, check: "grant" });
  }
  for (const runtime of RUNTIMES.filter((name) => name !== "claude-code")) {
    expect(resolve({ agent: agentOf(`{ runtime: ${runtime} }`) })).toEqual({
      ...{ allowed: false, check: "runtime" },
      reason: expect.stringContaining(`"${runtime}"`),
    });
  }
});

it("AC2 of #220 the repo cannot allow it for itself", () => {
  for (const key of ["mode", "execution", "local", "grants"]) {
    expect(() => parseConfig(`${key}: local`)).toThrow(ConfigError);
    expect(() => parseConfig(`agent: { ${key}: local }`)).toThrow(ConfigError);
  }
  expect(grantSchema.safeParse({ ...grant, network: "all" }).success).toBe(false);
});

it("AC3 of #220 stops, and never chooses another place or agent", () => {
  const away = resolve({ unavailable: "bwrap is missing. Install bubblewrap." });
  expect(away).toEqual({
    ...{ allowed: false, check: "isolation" },
    reason: "This computer cannot keep a worker apart: bwrap is missing. Install bubblewrap.",
  });
  const more = resolve({ agent: agentOf("{ max_usd: 2.5 }") });
  expect(more).toEqual({
    ...{ allowed: false, check: "limit" },
    reason: expect.stringMatching(/asks for \$2.5 .* at most \$2 for o\/r\. Lower agent\.max_usd/),
  });
  for (const no of [away, more]) expect(no).not.toHaveProperty("mode");
});
