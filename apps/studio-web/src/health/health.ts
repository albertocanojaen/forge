/** What `forge doctor --json` will answer. A failure or a warning always says how to fix it. */
export type Check = { id: string; area: string; message: string } & (
  | { status: "pass" }
  | { status: "warn" | "fail"; fix: Fix }
);

/** `opens` is the screen where the person makes the fix. */
export type Fix = { text: string; actions: { label: string; opens?: "mcp" }[] };

export type HealthReport = { ranAt: Date; checks: Check[] };

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const inWords = (count: number) => NUMBERS[count] ?? String(count);

const count = (report: HealthReport, status: Check["status"]) =>
  report.checks.filter((check) => check.status === status).length;

export const failures = (report: HealthReport) => count(report, "fail");

const SAME = "Claude Code, Codex and the runs of Forge";

export function headline(report: HealthReport): { title: string; intro: string } {
  const failed = failures(report);
  const warned = count(report, "warn");
  if (failed > 0)
    return {
      title: `${inWords(failed)} ${failed === 1 ? "thing needs" : "things need"} a fix`,
      intro: `Until then, ${SAME} do not behave the same for everyone on this repo.`,
    };
  const intro = `${SAME} behave the same for everyone on this repo.`;
  if (warned > 0)
    return { title: `Nothing failed, ${warned} ${warned === 1 ? "warning" : "warnings"}`, intro };
  return { title: "Every check passed", intro };
}

export function ago(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 60_000));
  const say = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return say(minutes, "minute");
  if (minutes < 24 * 60) return say(Math.floor(minutes / 60), "hour");
  return say(Math.floor(minutes / (24 * 60)), "day");
}
