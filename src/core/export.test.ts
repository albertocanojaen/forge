import { expect, it } from "vitest";
import { readExport, writeExport } from "./export.js";

it("leaves out stories without Forge, which an older Forge would count with no cost", () => {
  const time = "2026-01-01T00:00:00.000Z";
  const story = { repo: "o/r", kind: "bug", state: "merged" } as const;
  const text = writeExport({ from: time, to: time, complete: true, repos: ["o/r"] }, [
    { ...story, costs: [], records: [] },
    { ...story, costs: [], records: [], outside: true },
  ]);
  expect(readExport(text).stories).toHaveLength(1);
});
