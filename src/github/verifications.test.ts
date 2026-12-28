import { expect, it } from "vitest";
import { createPublishApi } from "../local/publish.js";
import { createApi } from "./api.js";

it("AC1 of #249 starts the workflow of the default branch with the pull request and its commit", async () => {
  const calls: [string, string, unknown][] = [];
  const api = createApi({
    token: async () => "t",
    fetch: async (address, init) => {
      const path = String(address).replace("https://api.github.com/", "");
      const { method = "GET", body } = init ?? {};
      calls.push([method, path, body && JSON.parse(String(body))]);
      if (path === "repos/o/r") return Response.json({ default_branch: "main" });
      if (path === "repos/o/r/actions/workflows/forge-verify.yml") {
        return Response.json({ state: "active" });
      }
      if (path.endsWith("/dispatches")) return new Response(null, { status: 204 });
      return new Response("{}", { status: 404 });
    },
  });
  const publish = createPublishApi(api, "o/r");
  expect(await publish.canVerify()).toBe(true);
  await publish.startVerification(41, "abc");
  expect(calls.filter(([method]) => method === "POST")).toEqual([
    [
      ...["POST", "repos/o/r/actions/workflows/forge-verify.yml/dispatches"],
      { ref: "main", inputs: { pull: "41", commit: "abc" } },
    ],
  ]);
  expect(await publish.verifications(41, "abc")).toEqual([]);
  expect(await createPublishApi(api, "o/other").canVerify()).toBe(false);
});
