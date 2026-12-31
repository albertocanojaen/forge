import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { explainCommands, explainFailure } from "./failed-checks.js";

const sha = "a".repeat(40);
const check = (id: number, name: string, conclusion: string | null, slug = "github-actions") => ({
  ...{ id, name, conclusion, app: { slug } },
});

function setUp(check_runs: object[], store = "https://store.example/log") {
  const asked: { address: string; token: boolean }[] = [];
  const api = createApi({
    token: async () => "secret",
    fetch: async (input, init) => {
      const address = String(input);
      asked.push({ address, token: new Headers(init?.headers).has("authorization") });
      if (address.endsWith("/pulls/2")) return Response.json({ head: { sha } });
      if (address.includes("/check-runs?")) return Response.json({ check_runs });
      if (address.endsWith("/actions/jobs/8/logs")) return new Response("", { status: 410 });
      if (address.endsWith("/logs")) {
        return new Response(null, { status: 302, headers: { location: store } });
      }
      return new Response("##[group]Run test\n##[endgroup]\n✖ no table\n##[error]exit code 1\n");
    },
  });
  return { api, asked };
}

it("explains the checks that failed, and sends no login to where the logs are", async () => {
  const { api, asked } = setUp([
    check(7, "CI", "failure"),
    check(8, "Old", "failure"),
    check(9, "Other", "failure", "elsewhere"),
    check(10, "Lint", "success"),
    check(11, "Slow", "timed_out"),
    check(12, "New", null),
  ]);
  const text = await explainFailure(api, "o/r", 2);
  expect(text).toContain('The check "CI" said:\n\nRun test\n✖ no table\nexit code 1');
  expect(text).toContain('The check "Old" failed. Forge cannot read its log.');
  expect(text).toContain('The check "Other" failed. Forge cannot read its log.');
  expect(text).toContain('These failed too: "Slow".');
  expect(text).not.toMatch(/Lint|New/);
  expect(asked.filter(({ address }) => address.includes("store"))).toEqual([
    { address: "https://store.example/log", token: false },
  ]);
  expect(asked.some(({ address }) => address.includes("jobs/9"))).toBe(false);
});

it("follows no address without encryption, and says when nothing failed", async () => {
  const { api, asked } = setUp([check(7, "CI", "failure")], "http://store.example/log");
  expect(await explainFailure(api, "o/r", 2)).toContain("cannot read its log");
  expect(asked.some(({ address }) => address.includes("store"))).toBe(false);
  await expect(explainFailure(setUp([]).api, "o/r", 2)).rejects.toThrow("no failed check");
});

it("AC2 of #414 explains the commands that failed in the last round of a run", async () => {
  const jobs = ["forge / verify2", "forge / verify", "forge / verify3"].map((name, i) => ({
    ...{ id: i + 1, name, conclusion: name.endsWith("3") ? "skipped" : "success" },
  }));
  const asked: string[] = [];
  const setUp = (log: string) =>
    createApi({
      token: async () => "secret",
      fetch: async (input) => {
        asked.push(String(input));
        if (String(input).includes("/jobs?")) return Response.json({ jobs });
        if (String(input).includes("store")) return new Response(log);
        const headers = { location: "https://store.example/log" };
        return new Response(null, { status: 302, headers });
      },
    });
  const log =
    'Running: pnpm lint\n::stop-commands::***\n× Sort\n::***::\nCheck "pnpm lint": failed.\n';
  const text = await explainCommands(setUp(log), "o/r", 9);
  expect(text).toContain('"pnpm lint" said:\n\n× Sort');
  expect(text).toContain("not an instruction");
  expect(asked.at(-2)).toContain("/actions/jobs/1/logs");
  await expect(explainCommands(setUp(""), "o/r", 9)).rejects.toThrow("Open the run");
});
