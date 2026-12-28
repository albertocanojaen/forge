import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addCosts, readCosts, writeCosts } from "../core/cost.js";
import { type LocalNote, readLocalNote, writeLocalNote } from "../core/local-note.js";
import { PROOF_MARKER } from "../report/proof-comment.js";
import { readProof } from "../report/read-comments.js";
import type { Comment } from "./client.js";
import { concludeJob } from "./conclude-job.js";

const [COMMIT, OTHER] = ["1".repeat(40), "2".repeat(40)];
let folder: string;
let head: string;
let body: string;
let comments: Comment[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-conclude-"));
  mkdirSync(join(folder, "verify"));
  [head, body, comments] = [COMMIT, "", []];
  const criteria = ["AC1", "AC2"].map((id) => ({ id, text: "It works." }));
  const text = { title: "Cart", story: "", readFirst: "", outOfScope: "" };
  write("work-item.json", { issue: 9, ...text, criteria, baseSha: "3".repeat(40) });
  tested("passed");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const write = (name: string, value: unknown) =>
  writeFileSync(join(folder, name), JSON.stringify(value));
function tested(second: "passed" | "failed") {
  const tests = [
    { name: "AC1 a", status: "passed", criteria: ["AC1"] },
    { name: "AC2 b", status: second, criteria: ["AC2"] },
  ];
  const failed = second === "failed" ? 1 : 0;
  write("verify/test-results.json", {
    report: { passed: 2 - failed, failed, skipped: 0, tests },
  });
  write("verify/screenshots.json", { saved: [], skipped: [], complete: true });
}
const noteOf = (commit: string, second: LocalNote["criteria"][number]["status"] = "proven") =>
  writeLocalNote({
    ...{ version: 1, run: 5, commit, patch: "a".repeat(64), fingerprint: "b".repeat(64) },
    criteria: [
      { id: "AC1", status: "proven" },
      { id: "AC2", status: second },
    ],
  });
async function conclude(commit = COMMIT, run = "70") {
  const lines: string[] = [];
  const code = await concludeJob({
    environment: {
      ...{ FORGE_COMMIT: commit, FORGE_PULL: "41", FORGE_RESULTS: "8", GITHUB_TOKEN: "t" },
      ...{ GITHUB_API_URL: "https://api.test", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: run },
      ...{ GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com" },
    },
    ...{ folder, log: (line) => lines.push(line) },
    github: {
      listComments: async () => comments,
      comment: async (_issue, text) => {
        comments.push({ id: comments.length + 1, author: "github-actions[bot]", body: text });
      },
      updateComment: async (id, text) => {
        for (const one of comments) if (one.id === id) one.body = text;
      },
      pullRequest: async () => ({
        ...{ open: true, base: "main", body },
        head: { branch: "forge/issue-9", sha: head, repo: "o/r" },
      }),
      issue: async () => ({ title: "Cart", body: "" }),
    },
  });
  return { code, text: comments.at(-1)?.body ?? "", log: lines.join("\n") };
}

it("AC3 of #249 shows both sources and the newest commit in one comment, however often CI ends", async () => {
  body = `Made here.\n\n${noteOf(COMMIT)}`;
  const { code, text } = await conclude();
  expect(code).toBe(0);
  expect(text).toContain("**Two sources:** CI found the same for each criterion");
  expect(text).toContain(`Newest commit of the pull request: ${COMMIT}, the one that was tested.`);
  expect((await conclude()).code).toBe(0);
  expect((await conclude(COMMIT, "71")).text).toContain("/actions/runs/71/");
  expect(comments).toHaveLength(1);
  // The page reads it as any other proof.
  expect(readProof(comments[0]?.body ?? "")?.criteria.map(({ status }) => status)).toEqual([
    ...["proven", "proven"],
  ]);
});

it("AC3 of #249 names each criterion that the two do not agree on, and counts the one of CI", async () => {
  body = noteOf(COMMIT);
  tested("failed");
  const { code, text } = await conclude();
  expect(code).toBe(1);
  expect(text).toContain("do not agree");
  expect(text).toContain("<li>AC2: failed in CI, proven on the computer</li>");
  expect(text).not.toContain("<li>AC1");
  expect(readProof(text)?.criteria[1]?.status).toBe("failed");
});

it("AC3 of #249 does not compare with a note about another commit", async () => {
  body = noteOf(OTHER, "failed");
  const { text } = await conclude();
  expect(text).toContain(`tested commit ${OTHER}, which is another one`);
  expect(text).not.toContain("<li>AC2");
  // A note in a comment about this commit is newer than the one in the text.
  comments.unshift({ id: 9, author: "ana", body: noteOf(COMMIT) });
  expect((await conclude()).text).toContain("CI found the same");
});

it("AC2 of #249 fails when somebody pushed during the tests, and says it", async () => {
  body = noteOf(COMMIT);
  head = OTHER;
  const { code, text } = await conclude();
  expect(code).toBe(1);
  expect(text).toContain(`**Out of date:** the newest commit of the pull request is ${OTHER}`);
});

it("AC3 of #249 keeps the comment about the newest commit when an old run runs again", async () => {
  head = OTHER;
  await conclude(OTHER);
  const before = comments[0]?.body;
  const { code, log } = await conclude(COMMIT, "60");
  expect(code).toBe(1);
  expect(log).toContain("It stays.");
  expect(comments.map((one) => one.body)).toEqual([before]);
});

it("AC2 of #249 fails without results, and keeps what the story cost", async () => {
  rmSync(join(folder, "verify"), { recursive: true });
  const cost = { run: 3, attempt: 1, ...addCosts([]) };
  const old = `x\n\n${writeCosts([cost])}\n\n${PROOF_MARKER}`;
  comments = [
    { id: 1, author: "eve", body: old },
    { id: 2, author: "github-actions[bot]", body: old },
  ];
  const { code, text } = await conclude();
  expect(code).toBe(1);
  expect(text).toContain("There are no test results");
  expect(readCosts(text)).toEqual(readCosts(old));
  expect(comments[0]?.body).toBe(old);
});

it("AC2 of #251 shows other tools for the same commit, and what nobody knows", async () => {
  const here = { node: "24.0.0", manager: "npm@11.0.0", fingerprint: "b".repeat(64) };
  const note = readLocalNote(noteOf(COMMIT));
  if (!note) throw new Error("no note");
  body = writeLocalNote({ ...note, tools: here });
  const file = join(folder, "verify/test-results.json");
  const results = JSON.parse(readFileSync(file, "utf8"));
  const tools = { ...here, node: "24.1.0", fingerprint: null };
  write("verify/test-results.json", { ...results, tools });
  const { text } = await conclude();
  expect(text).toContain(
    "<li>Node: 24.1.0 in CI, 24.0.0 on the computer (<strong>different</strong>)</li>",
  );
  expect(text).toContain(
    "<li>Package manager: npm@11.0.0 in CI, npm@11.0.0 on the computer (same)</li>",
  );
  expect(text).toContain("<li>Environment: unknown in CI, ");
  expect(text).toContain("(nobody knows if they are the same)");
  expect(readProof(text)?.criteria).toHaveLength(2);

  // Another commit is another candidate, so its tools say nothing here.
  body = writeLocalNote({ ...note, commit: OTHER, tools: here });
  expect((await conclude()).text).not.toContain("Tools of the two");
});
