import { expect, it } from "vitest";
import { AGENT_GUIDE } from "./agent-guide.js";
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
