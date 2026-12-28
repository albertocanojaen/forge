import { expect, it } from "vitest";
import { compareVersions, isVersion, newestFor } from "./version.js";

it("AC1 of #331 puts versions in their order", () => {
  const order = [
    "0.0.9",
    "0.1.0-alpha.9",
    "0.1.0-beta.2",
    "0.1.0-beta.10",
    "0.1.0",
    "0.2.0-beta.1",
    "0.10.0",
  ];
  expect(order.toReversed().sort(compareVersions)).toEqual(order);
  expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
});

it("AC1 of #331 finds the newest one, and gives nobody a beta who has a release", () => {
  const tags = { latest: "0.0.0-stage", beta: "0.1.0-beta.4" };
  expect(newestFor("0.1.0-beta.2", tags)).toBe("0.1.0-beta.4");
  expect(newestFor("0.1.0-beta.4", tags)).toBeUndefined();
  expect(newestFor("0.1.0-beta.5", tags)).toBeUndefined();
  expect(newestFor("0.1.0-beta.4", { latest: "0.1.0", beta: "0.1.0-beta.9" })).toBe("0.1.0");
  expect(newestFor("0.1.0", { latest: "0.1.0", beta: "0.2.0-beta.1" })).toBeUndefined();
});

it.each(["", "latest", "--force", "1.0", "0.1.0-beta", "0.1.0 x", "../x", "0.1.0-beta.1; id"])(
  "AC4 of #331 takes only a version, and not %j",
  (text) => expect(isVersion(text)).toBe(false),
);
