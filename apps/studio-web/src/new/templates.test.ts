import { expect, it } from "vitest";
import { neededBy } from "./templates.js";

it("finds all parts that the chosen ones need, also in a circle", () => {
  const parts = [
    { id: "shop", description: "", needs: ["login"] },
    { id: "login", description: "", needs: ["api"] },
    { id: "api", description: "", needs: ["login"] },
    { id: "worker", description: "", needs: [] },
  ];
  expect([...neededBy(["shop"], parts)]).toEqual(["login", "api"]);
  expect([...neededBy(["worker"], parts)]).toEqual([]);
});
