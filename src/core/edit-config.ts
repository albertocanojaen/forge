import { parseDocument } from "yaml";
import { type Config, parseConfig } from "./config.js";

/** The settings that the local page can change. */
export type EditableConfig = Pick<Config, "agent" | "app">;

/**
 * Puts the values in the text of `forge.yml`. Comments, other keys and values that are the same
 * stay as they are. Throws a `ConfigError` when the old or the new file is not valid.
 */
export function editConfig(source: string | undefined, values: EditableConfig): string {
  const old = parseConfig(source);
  let changed = false;
  const document = parseDocument(source ?? "");
  for (const section of ["agent", "app"] as const) {
    const before: Record<string, unknown> = old[section];
    for (const [key, value] of Object.entries(values[section])) {
      if (JSON.stringify(before[key]) !== JSON.stringify(value)) {
        document.setIn([section, key], value);
        changed = true;
      }
    }
    // Another agent has other limits, and those of the old one would not be valid.
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(values[section], key) && document.hasIn([section, key])) {
        document.deleteIn([section, key]);
        changed = true;
      }
    }
  }
  // The model and effort of the reviewer were for the agent of before.
  if (values.agent.runtime !== old.agent.runtime && typeof old.review === "object") {
    document.set("review", true);
  }
  // The other agents have no later rounds.
  if (values.agent.runtime !== "claude-code" && old.later_rounds) document.delete("later_rounds");
  if (!changed) return source ?? "";
  // Like the lists that are there, so that other lines stay the same.
  const flowCollectionPadding = !/\[[^\s\]]/.test(source ?? "");
  const text = document.toString({ lineWidth: 0, flowCollectionPadding });
  parseConfig(text);
  return source?.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
}
