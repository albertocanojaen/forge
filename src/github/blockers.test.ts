import { expect, it } from "vitest";
import { createApi } from "./api.js";
import { fakeBlockers } from "./blockers.fake.js";
import { openBlockers, openBlockersHere } from "./blockers.js";

const after = (...links: string[]) =>
  `## Blocked by\n\n${links.map((one) => `- ${one}`).join("\n")}\n`;

function setUp(known: Parameters<typeof fakeBlockers>[1], answer?: object) {
  const asked: Record<string, unknown>[] = [];
  const send: typeof fetch = async (_address, init) => {
    const { variables } = JSON.parse(String(init?.body));
    asked.push(variables);
    return Response.json(answer ?? fakeBlockers(variables, known));
  };
  return { asked, api: createApi({ token: async () => "t", fetch: send }) };
}

it("AC3 of #198 keeps what is open, and takes away what is closed or merged", async () => {
  const { api, asked } = setUp({
    open: ["o/r#1"],
    closed: ["o/r#2", "x/y#1"],
    merged: ["o/r#3"],
    // Anybody can name a branch of a fork like that.
    fork: ["o/r#4"],
  });
  const bodies = [after("#1", "#2"), "No section", after("#3", "X/y#1"), after("#4", "#99", "#1")];
  expect(await openBlockers(api, "O/r", bodies)).toEqual([["#1"], [], [], ["#4", "#99", "#1"]]);
  expect(asked).toHaveLength(1);
});

it("asks nothing without blockers, and at most for 50 at once", async () => {
  const { api, asked } = setUp({});
  expect(await openBlockers(api, "o/r", ["", "x"])).toEqual([[], []]);
  expect(asked).toEqual([]);
  const many = Array.from({ length: 200 }, (_, i) => `#${i + 1}`);
  // The number is too large for GitHub, which would refuse the whole request.
  const [open, other] = await openBlockers(api, "o/r", [
    after(...many),
    after("#99999999999", "#70"),
  ]);
  expect([open?.length, other]).toEqual([200, ["#99999999999", "#70"]]);
  expect(asked.map((one) => Object.keys(one).length / 4)).toEqual([50, 1]);
});

it("does not guess when GitHub gives no answer", async () => {
  const { api } = setUp({}, { data: null, errors: [{ message: "x" }] });
  await expect(openBlockers(api, "o/r", [after("#1")])).rejects.toThrow("did not say");
});

it("leaves out other repos for a job, which cannot see the private ones", async () => {
  const { api } = setUp({ open: ["o/r#1", "o/r#2"], closed: ["o/r#3"] });
  const body = after("#1", "O/r#2", "#3", "x/private#4", "o/r-two#5");
  expect(await openBlockersHere(api, "o/r", body)).toEqual(["#1", "O/r#2"]);
});
