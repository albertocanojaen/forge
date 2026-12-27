import { expect, it } from "vitest";
import { cleanMessage, cleanReason, failureComment, withoutCommands } from "./failure.js";

const comment = (reason: string | undefined, cancelled = false) =>
  failureComment({ job: "gate", cancelled, reason, runUrl: "https://github.test/run" });

it("AC1 names the job, the reason, the next step and the run", () => {
  expect(comment("No criteria.")).toBe(`**Forge stopped in the job \`gate\`.**

**Reason:**

\`\`\`text
No criteria.
\`\`\`

**Next step:** Solve this, then remove the label \`forge:ready\` from this issue and add it again.

[Open the run](https://github.test/run)`);
  for (const text of [comment(undefined), comment(""), comment("old", true)]) {
    expect(text).toMatch(/\*\*Reason:\*\* The \w+ .*\n\n\*\*Next step:\*\* Read the log of `gate`/);
  }
});

it("AC2 keeps mentions, links and Markdown of a reason inside a code block", () => {
  const text = comment("@ana\n````\n## x [y](https://evil.test) #1");
  expect(text).toContain("`````text\n@ana\n````\n## x [y](https://evil.test) #1\n`````\n");
});

it("AC2 breaks long lines without losing words", () => {
  const words = "word ".repeat(60).trim();
  const block = /text\n(.*)\n```/s.exec(comment(words))?.[1] ?? "";
  expect(Math.max(...block.split("\n").map((line) => line.length))).toBeLessThanOrEqual(100);
  expect(block.replaceAll("\n", " ")).toBe(words);
});

it.each([
  "Error: boom\n    at run (/home/x/a.js:1:2)\n    at async file:///x/b.js:3:4",
  "file:///x/a.js:12\n  throw x\n  ^",
  'Traceback (most recent call last):\n  File "/x/a.py", line 3, in <module>',
  "Exception in thread\n\tat com.x.Main.main(Main.java:5)",
  JSON.stringify("Error: boom\n    at run (/home/x/a.js:1:2)"),
])("AC2 drops the stack trace %j and keeps the rest", (trace) => {
  expect(cleanReason(`Check the key.\n\n${trace}\n\nThe end.`)).toBe("Check the key.\n\nThe end.");
});

it("AC2 hides environment values, also when they are split by invisible characters", () => {
  const environment = { HOME: "/home/runner", PATH: "/home/runner/bin:/bin", JOB: "implement" };
  expect(cleanReason("implement /home/run\u200bner \u001b/home/runner/bin:/bin", environment)).toBe(
    "implement [HOME] [PATH]",
  );
});

it("AC2 limits the length and the number of lines", () => {
  expect(cleanReason("x".repeat(100_000))).toBe(`${"x".repeat(1_500)}…`);
  expect(cleanReason("x\n".repeat(200)).split("\n")).toHaveLength(40);
});

it("AC1 of #49 leaves no command for the runner in text that a job logs", () => {
  const text = "a ::b\n::error::x\r\t::add-mask::y ##[warning]z\n:::: \u00a0";
  const safe = withoutCommands(text);
  for (const line of safe.split(/[\r\n]/)) expect(line.trimStart().startsWith("::")).toBe(false);
  expect(safe).not.toContain("##[");
  expect(safe).toContain("a ::b");
  expect(withoutCommands("::a\n::b")).toBe(": :a\n: :b");
});

it("AC2 of #232 leaves no secret, color or command in the message of a test, and keeps where it was", () => {
  const environment = { MY_TOKEN: "abc-secret-1" };
  const text =
    "\u001b[31mgot abc-sec\u200bret-1\u001b[39m\r\n::error::x\n##[error]y\n at cart.test.ts:12:3";
  expect(cleanMessage(text, environment)).toBe(
    "got [MY_TOKEN]\n: :error::x\n# #[error]y\n at cart.test.ts:12:3",
  );
  // A secret at the end is replaced before the text is cut.
  const long = cleanMessage(`${"x".repeat(990)}abc-secret-1${"y".repeat(50)}`, environment);
  expect(long).toHaveLength(1_000);
  expect(long).not.toContain("abc");
});
