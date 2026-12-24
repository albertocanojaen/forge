import { expect, it } from "vitest";
import { AGENT_GUIDE } from "./agent-guide.js";
import { parseConfig, RUNTIMES } from "./config.js";

it.each(RUNTIMES)("offers only valid values for %s, with the defaults in the middle", (runtime) => {
  const { models, presets } = AGENT_GUIDE[runtime];
  for (const { values } of presets) {
    expect(parseConfig(JSON.stringify({ agent: values })).agent).toEqual(values);
    expect(models.map(({ id }) => id)).toContain(values.model);
  }
  expect(presets[1]?.values).toEqual(parseConfig(JSON.stringify({ agent: { runtime } })).agent);
});
