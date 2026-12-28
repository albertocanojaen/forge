import { expect, it } from "vitest";
import { AGENT_GUIDE, isListOld, MODELS_CHECKED } from "./agent-guide.js";
import { EFFORTS, parseConfig, RUNTIMES } from "./config.js";

it.each(RUNTIMES)("offers only valid values for %s, with the defaults in the middle", (runtime) => {
  const { models, efforts, presets } = AGENT_GUIDE[runtime];
  for (const { values } of presets) {
    expect(parseConfig(JSON.stringify({ agent: values })).agent).toEqual(values);
    expect(models.map(({ id }) => id)).toContain(values.model);
  }
  for (const { id } of efforts) {
    const values = { ...presets[1]?.values, ...(id && { effort: id }) };
    expect(parseConfig(JSON.stringify({ agent: values })).agent).toEqual(values);
  }
  expect(presets[1]?.values).toEqual(parseConfig(JSON.stringify({ agent: { runtime } })).agent);
});

it("AC2 of #229 says for each effort of Claude Code when it is worth it", () => {
  const { efforts } = AGENT_GUIDE["claude-code"];
  expect(efforts.map(({ id }) => id)).toEqual(["", ...EFFORTS]);
  for (const { about } of efforts) expect(about).toMatch(/^[^\n]{10,70}$/);
});

it("AC1 of #255 has the day on which a person checked the models", () => {
  expect(MODELS_CHECKED).toMatch(/^20\d\d-[01]\d-[0-3]\d$/);
  expect(Date.parse(MODELS_CHECKED)).toBeLessThanOrEqual(Date.now());
});

it("AC2 of #255 calls the list old after 60 days", () => {
  expect(isListOld(Date.parse("2026-03-02T00:00:00Z"), "2026-01-01")).toBe(false);
  expect(isListOld(Date.parse("2026-03-02T00:00:01Z"), "2026-01-01")).toBe(true);
});
