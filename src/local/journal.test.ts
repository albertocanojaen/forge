import { spawn } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateOf } from "../core/execution.js";
import { parseWorkItem } from "../core/work-item.js";
import { type Lease, openJournal, remainingOf, StaleLease } from "./journal.js";

let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "forge-journal-test-"));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

const story = (issue = 9, repository = "o/r") => ({
  ...{ repository, runtime: "claude-code" as const, limit: 5 },
  workItem: parseWorkItem({
    ...{ issue, title: "The secret title", baseSha: "a".repeat(40) },
    body: "The secret story\n\n## Acceptance criteria\n\n- AC1: It works.",
  }),
  request: {
    clone: "/clone",
    baseBranch: "main",
    textDigest: "d",
    head: null,
    by: "command" as const,
  },
});
const [first, second] = [1, 2].map((pid) => ({ boot: "b", pid, started: "1" })) as [
  { boot: string; pid: number; started: string },
  { boot: string; pid: number; started: string },
];
/** A process, and the ones that are alive next to it. */
const open = (owner = first, alive = [first, second]) =>
  openJournal({
    data,
    now: () => 1_000,
    owner,
    isAlive: ({ pid }) => alive.some((one) => one.pid === pid),
  });
function take(journal = open(), issue = 9): Lease {
  const claimed = journal.claim(story(issue));
  if (!claimed.acquired) throw new Error(`run ${claimed.run} has it`);
  return claimed.lease;
}
/** Every file of the journal in a folder. */
const files = (name: string) =>
  readdirSync(join(data, "journal", name), { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name));

describe("AC1 of #239", () => {
  it("AC1 of #239 only one of many processes gets the story, and all get its run", async () => {
    const script = `
      import { existsSync } from "node:fs";
      import { registerHooks } from "node:module";
      // Node runs TypeScript, but does not find "./a.ts" for "./a.js".
      registerHooks({ resolve(name, context, next) {
        try { return next(name, context); } catch { return next(name.replace(/js$/, "ts"), context); }
      } });
      const { openJournal } = await import(${JSON.stringify(join(import.meta.dirname, "journal.ts"))});
      const journal = openJournal({ data: process.argv[1] });
      while (!existsSync(process.argv[1] + "/go")) {}
      const claimed = journal.claim(JSON.parse(process.argv[2]));
      console.log(JSON.stringify([claimed.acquired, claimed.acquired ? claimed.lease.run : claimed.run]));
      setTimeout(() => {}, 1500);`;
    const args = ["--input-type=module", "--eval", script, data, JSON.stringify(story())];
    const children = Array.from({ length: 8 }, () => {
      const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
      return new Promise<[boolean, number]>((resolve) => {
        let text = "";
        child.stdout.on("data", (part) => {
          text += part;
        });
        child.on("close", () => resolve(JSON.parse(text)));
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    writeFileSync(join(data, "go"), "");
    const all = await Promise.all(children);
    expect(all.filter(([acquired]) => acquired)).toHaveLength(1);
    expect(new Set(all.map(([, run]) => run)).size).toBe(1);
    expect(openJournal({ data }).runs()).toHaveLength(1);
  }, 20_000);

  it("AC1 of #239 other stories are free, and the same one is again after its end", () => {
    const lease = take();
    expect(open(second).claim(story())).toEqual({ acquired: false, run: lease.run });
    expect(open(second).claim(story(9, "O/R"))).toEqual({ acquired: false, run: lease.run });
    expect(take(open(second), 10).run).not.toBe(lease.run);
    expect(open(second).claim(story(9, "o/other")).acquired).toBe(true);
    lease.enter("cancelled");
    lease.release();
    expect(take(open(second)).run).not.toBe(lease.run);
  });
});

describe("AC2 of #239", () => {
  it("AC2 of #239 the stages and the rest of the budget are there after a restart", () => {
    const lease = take();
    lease.enter("implementing");
    lease.spend(1.25);
    lease.enter("candidate");
    // The service stops here, and nothing is released.
    const again = open(second, [second]);
    const entry = again.read(lease.run);
    expect(entry?.execution.events.map(({ to }) => to)).toEqual(["implementing", "candidate"]);
    expect(entry && remainingOf(entry)).toBe(3.75);
    const next = again.resume(lease.run);
    next.enter("verifying");
    next.spend(undefined);
    expect(remainingOf(next.entry())).toBeUndefined();
    expect(open().read(lease.run)?.execution.events).toHaveLength(3);
  });

  it("AC2 of #239 a damaged record goes to quarantine, and the others still count", () => {
    const [bad, cut, good] = [take(open(), 1), take(open(), 2), take(open(), 3)];
    good.enter("implementing");
    const fileOf = ({ run }: Lease) => files("runs").find((one) => one.includes(`/${run}/`)) ?? "";
    const text = readFileSync(fileOf(bad), "utf8");
    writeFileSync(fileOf(bad), text.replace('"round": 1', '"round": 3'));
    truncateSync(fileOf(cut), 40);
    const journal = open(second, [second]);
    expect(journal.runs().map(({ execution }) => execution.run)).toEqual([good.run]);
    expect(journal.quarantined).toHaveLength(2);
    expect(files("quarantine").sort()).toEqual([...journal.quarantined].sort());
    expect(open(second).quarantined).toEqual([]);
    expect(() => journal.resume(bad.run)).toThrow(/no run .* or its record is damaged/);
    // Nobody can say what that run did, but the story is not lost.
    expect(take(journal, 1).run).not.toBe(bad.run);
  });

  it("AC2 of #259 records of a newer Forge stay as they are, and nothing starts", () => {
    const [old, next] = [take(open(), 1), take(open(), 2)];
    const file = files("runs").find((one) => one.includes(`/${next.run}/`)) ?? "";
    const text = readFileSync(file, "utf8").replaceAll('"version": 1', '"version": 2');
    writeFileSync(file, text);
    const before = files("");
    const journal = open(second, [second]);
    expect(journal.paused()).toContain("Run `forge update`");
    expect(journal.runs().map(({ execution }) => execution.run)).toEqual([old.run]);
    for (const issue of [2, 3]) expect(() => take(journal, issue)).toThrow("A newer version");
    expect(() => journal.resume(old.run)).toThrow("A newer version");
    expect(journal.quarantined).toEqual([]);
    expect(files("")).toEqual(before);
    expect(readFileSync(file, "utf8")).toBe(text);
    // The newer Forge again.
    writeFileSync(file, text.replaceAll('"version": 2', '"version": 1'));
    expect(open(second).paused()).toBeUndefined();
  });

  it("AC2 of #239 a damaged claim does not give its number to another process", () => {
    const old = take();
    const [claim = ""] = files("stories");
    writeFileSync(claim, "{");
    const lease = take(open(second));
    expect(lease.run).not.toBe(old.run);
    expect(() => old.enter("implementing")).toThrow(StaleLease);
  });

  it("keeps no text of the story and no key", () => {
    const lease = take();
    lease.enter("implementing");
    lease.enter("failed", "The agent stopped.");
    const all = [...files("runs"), ...files("stories")].map((one) => readFileSync(one, "utf8"));
    expect(all.join()).not.toMatch(/secret|AC1/);
    expect(all.join()).toContain("The agent stopped.");
  });
});

describe("AC3 of #239", () => {
  it("AC3 of #239 a late result of an old process changes nothing", () => {
    const old = take();
    old.enter("implementing");
    expect(() => open(second).resume(old.run)).toThrow(/works on o\/r#9 now/);
    const lease = open(second, [second]).resume(old.run);
    expect(stateOf(lease.get())).toBe("implementing");
    expect(() => old.enter("candidate")).toThrow(StaleLease);
    expect(() => old.spend(9)).toThrow(/took over run \d+, so this result came too late/);
    old.release();
    expect(open().read(old.run)?.execution.events).toHaveLength(1);
    // The new one goes on.
    lease.enter("cancelled");
    expect(open().state(old.run)).toBe("cancelled");
  });

  it("AC3 of #239 also when it writes at the same moment as the takeover", () => {
    const old = take();
    old.enter("implementing");
    const [file = ""] = files("runs");
    open(second, [second]).resume(old.run).enter("cancelled");
    // It looked at the lease right before the takeover, and writes right after it.
    writeFileSync(file, readFileSync(file, "utf8").replace('"implementing"', '"failed"'));
    expect(open().state(old.run)).toBe("cancelled");
  });

  it("AC3 of #239 a process knows itself, and no other one with its number", async () => {
    const { isRunning } = await import("./journal.js");
    const lease = take(openJournal({ data }));
    const { owner } = lease.entry();
    expect(isRunning(owner)).toBe(true);
    expect(isRunning({ ...owner, started: "1" })).toBe(false);
    expect(isRunning({ ...owner, boot: "another" })).toBe(false);
  });
});
