import { describe, expect, it } from "vitest";
import { changeOf, type Deployment, didNothing, environmentOf, type Step } from "./environments.js";

const done = (name: string, conclusion = "success"): Step => ({ name, conclusion });
/** What GitHub says about a deployment of `templates/product` without a server. */
const NOTHING = [
  done("Set up job"),
  done("Run missing=()"),
  ...["Run gh run download", "Run set -euo pipefail", "Run actions/upload-artifact@c"].map((name) =>
    done(name, "skipped"),
  ),
  done("Complete job"),
];
const deployment = (commit: string, state: string | null, more: Partial<Deployment> = {}) => ({
  ...{ commit, state, at: "2027-01-01T10:00:00Z", log: `log-${commit}` },
  ...more,
});
const read = (all: Deployment[], steps: Record<string, Step[]> = {}) =>
  environmentOf("staging", all, async ({ commit }) => steps[commit]);

describe("environmentOf", () => {
  it("AC1 of #451 says what is live, since when and by whom", async () => {
    const more = { by: "ana", branch: "develop", address: "https://shop.example" };
    expect(await read([deployment("b", "SUCCESS", more), deployment("a", "INACTIVE")])).toEqual({
      name: "staging",
      live: {
        ...{ commit: "b", at: "2027-01-01T10:00:00Z", by: "ana", branch: "develop", log: "log-b" },
      },
      address: "https://shop.example",
    });
  });

  it("AC1 of #451 does not call it live when a good job deployed nothing", async () => {
    const all = [deployment("b", "SUCCESS"), deployment("a", "INACTIVE")];
    const { live, last } = await read(all, { b: NOTHING });
    expect([live?.commit, last?.commit, last?.state]).toEqual(["a", "b", "nothing"]);
    expect(await read(all, { a: NOTHING, b: NOTHING })).not.toHaveProperty("live");
    expect(didNothing([done("Run a"), done("Run on failure", "skipped"), done("Run b")])).toBe(
      false,
    );
    expect(didNothing([done("Set up job"), done("Run deploy")])).toBe(false);
  });

  it("AC4 of #451 names the step that failed, and what still runs", async () => {
    const all = [deployment("b", "FAILURE"), deployment("a", "SUCCESS")];
    const { live, last } = await read(all, { b: [done("Run a"), done("Run b", "failure")] });
    expect(live?.commit).toBe("a");
    expect(last).toMatchObject({ commit: "b", state: "failed", step: "Run b", log: "log-b" });
  });

  it.each([
    ["WAITING", "waiting"],
    ["IN_PROGRESS", "running"],
    [null, "running"],
  ])("AC1 of #451 says that a new one is not live yet: %s", async (state, shown) => {
    const found = await read([deployment("b", state), deployment("a", "SUCCESS")]);
    expect([found.live?.commit, found.last?.state]).toEqual(["a", shown]);
  });

  it("AC1 of #451 shows nothing as live after an environment was switched off", async () => {
    expect(await read([deployment("a", "INACTIVE")])).toEqual({ name: "staging" });
    expect(await read([])).toEqual({ name: "staging" });
  });
});

it("AC2 of #451 finds the pull request of a commit, for both ways to merge", () => {
  expect(changeOf("Show the total (#12)\n\nText (#9)")).toEqual({
    title: "Show the total",
    pull: 12,
  });
  expect(changeOf("Merge pull request #7 from o/forge/issue-3\n\nSend a mail")).toEqual({
    title: "Send a mail",
    pull: 7,
  });
  expect(changeOf("Merge branch 'main' into develop")).toBeUndefined();
});
