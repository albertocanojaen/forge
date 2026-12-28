import { expect, it } from "vitest";
import { createApi } from "./github/api.js";
import { fakeRepo } from "./github/repo.fake.js";
import { replayStories } from "./replay.js";

const WORKFLOW = "    uses: x/forge/.github/workflows/forge.yml@abc\n";

async function run(args: string[]) {
  const repo = fakeRepo({ ".github/workflows/forge.yml": WORKFLOW });
  const lines: string[] = [];
  const since: unknown[] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      if (String(address).includes("/actions/runs?")) return Response.json({ workflow_runs: [] });
      if (!String(address).endsWith("/graphql")) return repo.send(address, init);
      since.push(JSON.parse(String(init?.body)).variables.since);
      const issues = { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] };
      return Response.json({ data: { repository: { issues } } });
    },
  });
  const now = () => Date.UTC(2026, 0, 31);
  const code = await replayStories({ args, api, log: (line) => lines.push(line), now });
  return { code, text: lines.join("\n"), since, writes: repo.writes };
}

it("AC3 of #245 reads the days that a person names, writes nothing and says what is missing", async () => {
  const { code, text, since, writes } = await run(["o/r", "--days", "30"]);
  expect(code).toBe(0);
  expect(since[0]).toBe("2026-01-01T00:00:00.000Z");
  expect(text).toContain("No verdict yet.");
  expect(text).toContain("GitHub had more than Forge read");
  expect(writes).toEqual([]);
});

it.each([
  [[], "There is no repo"],
  [["shop"], "is not the name of a repo"],
  [["o/r", "--days", "0"], "whole number from 1 to 365"],
  [["--what"], "--what"],
])("says how to use it for %j", async (args, why) => {
  const { code, text, since } = await run(args);
  expect([code, since]).toEqual([1, []]);
  expect(text).toContain(why);
  expect(text).toContain('Run "forge replay OWNER/REPO"');
});
