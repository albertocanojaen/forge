import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { readInfrastructure } from "./environments.js";

const SHA = "a".repeat(40);
const LOG = "https://github.com/o/shop/actions/runs/5/job/6";
const deployed = (state: string, environmentUrl: string | null = null) => ({
  ...{ commitOid: SHA, createdAt: "2027-01-01T10:00:00Z", creator: { login: "ana" } },
  ...{ ref: { name: "main" }, latestStatus: { state, logUrl: LOG, environmentUrl } },
});
type Fake = { environments: Record<string, object[]>; main?: boolean; missing?: boolean };

function read({ environments, main = true, missing = false }: Fake) {
  const asked: string[] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      const path = new URL(String(address)).pathname.replace("/repos/o/shop/", "");
      asked.push(path);
      if (path === "/graphql") {
        const { variables } = JSON.parse(String(init?.body));
        const nodes = Object.keys(environments).map((name) => ({ name }));
        const repository = variables.e0
          ? Object.fromEntries(
              Object.entries(variables).flatMap(([key, value]) =>
                Array.isArray(value) ? [[key, { nodes: environments[value[0]] }]] : [],
              ),
            )
          : {
              defaultBranchRef: { name: main ? "develop" : "main" },
              main: { name: "main" },
              config: null,
              environments: { nodes },
            };
        return Response.json({ data: { repository } });
      }
      if (path === "actions/jobs/6") {
        return Response.json({ steps: [{ name: "Run deploy", conclusion: "failure" }] });
      }
      if (missing) return new Response("{}", { status: 404 });
      const messages = ["Show the total (#12)", "Fix a word", "Send a mail (#13)"];
      const commits = messages.map((message) => ({ commit: { message } }));
      return Response.json({ total_commits: 300, commits });
    },
  });
  return readInfrastructure(api, "o/shop").then((found) => ({ ...found, asked }));
}

it("AC1 AC4 of #451 reads each environment, staging first", async () => {
  const { environments } = await read({
    environments: {
      preview: [],
      production: [deployed("SUCCESS", "https://shop.example")],
      staging: [deployed("FAILURE", "javascript:alert(1)")],
    },
  });
  expect(environments.map(({ name }) => name)).toEqual(["staging", "production", "preview"]);
  expect(environments[0]?.last).toMatchObject({ state: "failed", step: "Run deploy", log: LOG });
  expect(environments[1]).toMatchObject({ address: "https://shop.example", live: { by: "ana" } });
});

it("AC1 of #451 takes no address that is not a page", async () => {
  const environments = { staging: [deployed("SUCCESS", "javascript:alert(1)")] };
  expect((await read({ environments })).environments[0]).not.toHaveProperty("address");
});

it("AC2 of #451 names what production does not have, the newest first", async () => {
  const live = await read({ environments: { production: [deployed("SUCCESS")] } });
  expect(live.asked.at(-1)).toBe(`compare/${SHA}...develop`);
  expect(live.waiting).toEqual({
    from: "production",
    changes: [
      { title: "Send a mail", pull: 13 },
      { title: "Show the total", pull: 12 },
    ],
    more: true,
  });
  const none = await read({ environments: { staging: [] } });
  expect(none.waiting?.from).toBe("main");
  expect(none.asked.at(-1)).toBe("compare/main...develop");
});

it("AC2 AC5 of #451 says nothing when there is nothing to compare", async () => {
  expect(await read({ environments: {}, main: false })).toEqual({
    environments: [],
    asked: ["/graphql"],
  });
  const gone = await read({ environments: { production: [deployed("SUCCESS")] }, missing: true });
  expect(gone).not.toHaveProperty("waiting");
});
