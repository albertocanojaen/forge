import { expect, it } from "vitest";
import { buildReviewPrompt, readVerdicts } from "./review.js";

const criteria = ["AC1", "AC2"].map((id) => ({ id, text: `the text of ${id}` }));
const verdict = (id: string, value = "accepted", reason = "cart.test.ts") => ({
  id,
  verdict: value,
  reason,
});
const answer = (...verdicts: object[]) => JSON.stringify({ verdicts });

it("AC2 of #17 reads one verdict with a reason for each criterion, in their order", () => {
  const good = [verdict("AC1"), verdict("AC2", "not_accepted")];
  expect(readVerdicts(answer(...good.toReversed()), criteria)).toEqual({ verdicts: good });
  // Models like to talk, to use a code block and to repeat the example.
  const chatty = `As asked: {"verdicts":[…]}\n\n\`\`\`json\n${answer(...good).replace("{", "{ ")}\n\`\`\`\n`;
  expect(readVerdicts(chatty, criteria)).toEqual({ verdicts: good });
});

it.each([
  ["no JSON", "All good!", "no JSON"],
  ["broken JSON", '{"verdicts": [}', "no JSON"],
  ["another word", answer(verdict("AC1", "fine"), verdict("AC2")), "given form"],
  ["no reason", answer(verdict("AC1", "accepted", " "), verdict("AC2")), "given form"],
  ["one more key", answer({ ...verdict("AC1"), sure: 1 }, verdict("AC2")), "given form"],
  ["a missing criterion", answer(verdict("AC1")), "exactly once"],
  ["a criterion twice", answer(verdict("AC1"), verdict("AC1")), "exactly once"],
  ["another criterion", answer(verdict("AC1"), verdict("AC2"), verdict("AC3")), "exactly once"],
])("AC2 of #17 refuses an answer with %s", (_name, text, problem) => {
  expect(readVerdicts(text, criteria)).toEqual({ problem: expect.stringContaining(problem) });
});

it("AC1 of #17 asks about each criterion, and leaves the texts of the issue in the file", () => {
  const prompt = buildReviewPrompt(criteria);
  expect(prompt).toContain("AC1, AC2");
  expect(prompt).not.toContain("the text of");
  expect(buildReviewPrompt(criteria, "It was bad.")).toContain("It was bad.");
});
