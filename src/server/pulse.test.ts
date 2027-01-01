import { expect, it } from "vitest";
import { createPulse } from "./pulse.js";

const SHOP = "https://shop.example/";
const publicHost = async () => ["93.184.216.34"];

it("AC3 of #451 says if an app answers, and since when not", async () => {
  let time = Date.parse("2027-01-01T10:00:00Z");
  let status: number | undefined = 200;
  let asked = 0;
  const pulse = createPulse({
    now: () => time,
    resolve: publicHost,
    ask: async () => {
      asked++;
      if (status === undefined) throw new Error("refused");
      return status;
    },
  });
  const later = (next: number | undefined) => {
    time += 60_000;
    status = next;
    return pulse(SHOP);
  };
  expect(await pulse(SHOP)).toEqual({ state: "answers" });
  await pulse(SHOP);
  expect(asked).toBe(1);
  const since = "2027-01-01T10:01:00.000Z";
  expect(await later(502)).toEqual({ state: "silent", since, why: "It answered 502." });
  expect(await later(undefined)).toEqual({ state: "silent", since, why: "Nothing answered." });
  expect(await later(404)).toEqual({ state: "answers" });
  expect(await later(500)).toMatchObject({ since: "2027-01-01T10:04:00.000Z" });
});

it.each([
  ["https://127.0.0.1/", []],
  ["https://[::1]/", []],
  ["https://router.example/", ["192.168.1.1"]],
  // One private address among them is enough.
  ["https://both.example/", ["93.184.216.34", "10.0.0.1"]],
  ["http://shop.example/", ["93.184.216.34"]],
])("AC3 of #451 never asks %s", async (address, hosts) => {
  let asked = 0;
  const pulse = createPulse({
    resolve: async () => hosts,
    ask: async () => {
      asked++;
      return 200;
    },
  });
  expect(await pulse(address)).toEqual({ state: "unknown" });
  expect(asked).toBe(0);
});
