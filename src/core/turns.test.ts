import { expect, it } from "vitest";
import { capacityOf, inTurn } from "./turns.js";

const need = { memoryMb: 6_000, cpus: 4 };

it("AC1 of #261 the smaller one of memory and processors says how many runs fit", () => {
  expect(capacityOf({ memoryMb: 24_000, cpus: 16 }, need)).toBe(4);
  expect(capacityOf({ memoryMb: 24_000, cpus: 8 }, need)).toBe(2);
  expect(capacityOf({ memoryMb: 13_000, cpus: 64 }, need)).toBe(2);
  expect(capacityOf({ memoryMb: 4_000, cpus: 2 }, need)).toBe(1);
});

it("AC2 of #261 a repo that adds more work does not keep another one waiting", () => {
  const starts: { repo: string; at: number }[] = [];
  let waiting = [1, 2, 3, 4].map((run) => ({ repo: "o/busy", run }));
  waiting.push({ repo: "o/quiet", run: 5 }, { repo: "o/quiet", run: 6 });
  const order: number[] = [];
  for (let at = 1; waiting.length > 0; at++) {
    const next = inTurn(waiting, starts)[0];
    if (!next) break;
    order.push(next.run);
    // GitHub does not look at capitals in names.
    starts.push({ repo: next.repo.toUpperCase(), at });
    waiting = waiting.filter((one) => one !== next);
    if (at < 4) waiting.push({ repo: "o/busy", run: 10 + at });
  }
  expect(order.slice(0, 4)).toEqual([1, 5, 2, 6]);
  expect(order).toHaveLength(9);
  // Several free places in one round are shared too.
  const all = [1, 2, 3].map((run) => ({ repo: "o/busy", run }));
  const mixed = inTurn([...all, { repo: "o/quiet", run: 9 }], [{ repo: "o/busy", at: 1 }]);
  expect(mixed.map(({ run }) => run)).toEqual([9, 1, 2, 3]);
});
