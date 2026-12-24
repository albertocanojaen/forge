import type { CriterionResult } from "../core/criteria.js";
import type { StoryProof } from "../core/stories.js";
import { PROOF_MARKER } from "./proof-comment.js";

/** Reads back what `proofComment` wrote, or gives `undefined` when it is another comment. */
export function readProof(body: string): StoryProof | undefined {
  if (!body.trimEnd().endsWith(PROOF_MARKER)) return undefined;
  const criteria: CriterionResult[] = [];
  // Every row is one line, and the texts in it cannot have a tag.
  for (const [, row = ""] of body.matchAll(/^<tr>(<td>.*<\/td>)<\/tr>$/gm)) {
    const [criterion = "", mark = "", tests = "", screenshots = ""] = row
      .slice(4, -5)
      .split("</td><td>");
    const [id = "", text = ""] = texts(criterion);
    const status = mark.endsWith(" proven")
      ? "proven"
      : mark.endsWith(" failed")
        ? "failed"
        : "no_proof";
    criteria.push({ id, text, status, tests: texts(tests), screenshots: texts(screenshots) });
  }
  const more = /^\*\*(\d+ more criteria) do not fit here:\*\* (\d+) failed, (\d+) without/m.exec(
    body,
  );
  if (more) {
    const [, text = "", failed, noProof] = more;
    const status = failed !== "0" ? "failed" : noProof !== "0" ? "no_proof" : "proven";
    criteria.push({ id: "…", text, status, tests: [], screenshots: [] });
  }
  const tests = /^\*\*(?:Tests|Tests failed|No test passed):\*\* (.+)\.$/m.exec(body)?.[1];
  const [, duration = "unknown", cost = "unknown"] =
    /^\*\*Time of the agent:\*\* (.+?)\. \*\*Estimated cost:\*\* (.+)\.$/m.exec(body) ?? [];
  const reviewCost = /^\*\*Review:\*\* .* \*\*Estimated cost:\*\* (.+)\.$/m.exec(body)?.[1];
  return {
    ...{ criteria, tests: tests ?? "no test results", cost, duration },
    ...(reviewCost && { reviewCost }),
  };
}

/** The reason in a comment of `failureComment`, or `undefined` when it is another comment. */
export function readFailure(body: string): string | undefined {
  const job = /^\*\*Forge stopped in the job `([a-z]+)`\.\*\*\n/.exec(body)?.[1];
  if (!job) return undefined;
  const block = /^\*\*Reason:\*\*\n\n(`{3,})text\n([\s\S]*?)\n\1$/m.exec(body)?.[2];
  const line = /^\*\*Reason:\*\* (.+)$/m.exec(body)?.[1];
  return `${job}: ${block ?? line ?? "unknown"}`;
}

/** The page of the run that a comment of Forge links to. */
export const readRunUrl = (body: string) =>
  /\[Open the run\]\((https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+)/.exec(body)?.[1];

const texts = (cell: string) =>
  [...cell.matchAll(/<code>(.*?)<\/code>/g)].map(([, text = ""]) =>
    text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
  );
