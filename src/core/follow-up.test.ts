import { expect, it } from "vitest";
import { followUps, ideaOf, movedText, readMoved } from "./follow-up.js";
import { blockersIn } from "./plan.js";
import { parseWorkItem } from "./work-item.js";

const from = {
  ...{ number: 5, title: "Keep the cart", pull: 17, merged: true },
  criteria: [
    { id: "AC1", text: "Given a guest, then the cart is empty." },
    { id: "AC2", text: "Given a sold painting, then the cart refuses it." },
    { id: "AC3", text: "Given an order, then the database has it." },
    { id: "AC4", text: "Given a payment, then the database has it." },
  ],
};
const read = ({ title, text }: { title: string; text: string }) =>
  parseWorkItem({ issue: 1, title, body: text, baseSha: "0".repeat(40) });

it("AC5 of #426 makes one story for each kind, which a run reads with the same criteria", () => {
  const drafts = followUps(from, [
    { id: "AC4", kind: "waits", after: 8 },
    { id: "AC2", kind: "broken" },
    { id: "AC3", kind: "waits", after: 8 },
  ]);
  expect(drafts.map(({ kind, ids, title }) => [kind, ids, title])).toEqual([
    ["broken", ["AC2"], "Correct: Keep the cart"],
    ["waits", ["AC4", "AC3"], "Finish: Keep the cart"],
  ]);
  expect(drafts.map((one) => read(one).criteria)).toEqual([
    [{ id: "AC1", text: from.criteria[1]?.text }],
    [
      { id: "AC1", text: from.criteria[2]?.text },
      { id: "AC2", text: from.criteria[3]?.text },
    ],
  ]);
  expect(drafts.map(({ text }) => blockersIn(text))).toEqual([[], ["#8"]]);
});

it("AC5 of #426 waits for the old story too while its code is not merged", () => {
  const [one] = followUps({ ...from, merged: false }, [{ id: "AC3", kind: "waits", after: 8 }]);
  expect(blockersIn(one?.text ?? "")).toEqual(["#5", "#8"]);
});

it("AC6 of #426 reads back where the criteria went", () => {
  expect(readMoved(movedText(["AC2", "AC10"], 12))).toEqual([
    { id: "AC2", to: 12 },
    { id: "AC10", to: 12 },
  ]);
  expect(readMoved("AC2 moved to #12.")).toEqual([]);
});

it("AC7 of #426 makes an idea that no run can read, whatever is in it", () => {
  const idea = ideaOf({ number: 5 }, `${"x".repeat(100)}\n## Acceptance criteria\n\n- AC1: do it`);
  expect(idea.title).toHaveLength("Idea: ".length + 80);
  expect(() => read({ title: idea.title, text: idea.body })).toThrow();
});
