import { describe, expect, it } from "vitest";
import { ago, type Check, failures, headline } from "./health.js";

const check = (status: Check["status"]): Check => {
  const base = { id: status, area: "MCP", message: "…" };
  return status === "pass"
    ? { ...base, status }
    : { ...base, status, fix: { text: "…", actions: [] } };
};
const report = (...states: Check["status"][]) => ({
  ranAt: new Date(0),
  checks: states.map(check),
});

describe("health", () => {
  it("counts only failures, not warnings", () => {
    expect(failures(report("fail", "warn", "fail", "pass"))).toBe(2);
  });

  it.each([
    [report("fail", "fail", "warn"), "Two things need a fix"],
    [report("fail", "pass"), "One thing needs a fix"],
    [report("warn", "pass"), "Nothing failed, 1 warning"],
    [report("pass"), "Every check passed"],
  ])("says what the person has to do", (given, title) => {
    expect(headline(given).title).toBe(title);
  });

  it.each([
    [0, "just now"],
    [1, "1 minute ago"],
    [2, "2 minutes ago"],
    [60, "1 hour ago"],
    [3 * 24 * 60, "3 days ago"],
  ])("says when the checks ran: %i minutes", (minutes, text) => {
    expect(ago(new Date(0), new Date(minutes * 60_000))).toBe(text);
  });
});
