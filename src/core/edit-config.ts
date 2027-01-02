import { isDeepStrictEqual } from "node:util";
import { type Document, parseDocument } from "yaml";
import { type Config, parseConfig } from "./config.js";
import type { ModelAdvice } from "./model-advice.js";

/** The settings that the local page can change. */
export type EditableConfig = Pick<Config, "agent" | "app"> & {
  forgedev?: ForgeDevConfig | undefined;
  /** Without it, those of the file stay. */
  other_agents?: Config["other_agents"];
};
export type ForgeDevConfig = NonNullable<Config["forgedev"]>;
export const NO_FORGEDEV: ForgeDevConfig = { choice: "me", trials: false };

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
  }
  // Another agent has other limits, and those of the old one would not be valid. A command that is
  // missing stays, because the page does not show all of them.
  for (const key of Object.keys(old.agent)) {
    if (!Object.hasOwn(values.agent, key) && document.hasIn(["agent", key])) {
      document.deleteIn(["agent", key]);
      changed = true;
    }
  }
  const forgedev = { ...NO_FORGEDEV, ...old.forgedev };
  for (const [key, value] of Object.entries(values.forgedev ?? forgedev)) {
    if (forgedev[key as keyof ForgeDevConfig] === value) continue;
    document.setIn(["forgedev", key], value);
    changed = true;
  }
  const others = old.other_agents ?? [];
  // One that is the default now is not another one any more.
  const next = (values.other_agents ?? others).filter(
    ({ runtime }) => runtime !== values.agent.runtime,
  );
  if (!isDeepStrictEqual(next, others)) {
    if (next.length > 0) document.set("other_agents", next);
    else document.delete("other_agents");
    changed = true;
  }
  // The model and effort of the reviewer were for the agent of before.
  if (values.agent.runtime !== old.agent.runtime && typeof old.review === "object") {
    document.set("review", true);
  }
  // The other agents have no later rounds.
  if (values.agent.runtime !== "claude-code" && old.later_rounds) document.delete("later_rounds");
  return changed ? textOf(document, source) : (source ?? "");
}

/** Changes the model in one place, and its effort only when the advice names one. */
export function editModel(
  source: string | undefined,
  { part, to }: Pick<ModelAdvice, "part" | "to">,
): string {
  parseConfig(source);
  const document = parseDocument(source ?? "");
  document.setIn([part, "model"], to.model);
  if (to.effort === null) document.deleteIn([part, "effort"]);
  else if (to.effort !== undefined) document.setIn([part, "effort"], to.effort);
  return textOf(document, source);
}

/** What a newer Forge changes in a `forge.yml` that is there: nothing that a person decided. */
export function updateConfig(
  source: string,
  own: { commit: string; app: Partial<Config["app"]>; baseBranch?: string | undefined },
): string {
  const old = parseConfig(source);
  const document = parseDocument(source);
  const branch = own.baseBranch !== undefined && own.baseBranch !== old.base_branch;
  if (branch) document.set("base_branch", own.baseBranch);
  const app = !document.has("app");
  if (app) document.set("app", own.app);
  // Without a change, the text stays exactly as it is.
  const text = branch || app ? textOf(document, source) : source;
  // The address of the documentation in the first line has the version of Forge.
  return text.replace(/^(\uFEFF?#.*\/blob\/)[0-9a-f]{64}(?=\/docs\/MVP\.md)/, `$1${own.commit}`);
}

function textOf(document: Document.Parsed, source: string | undefined): string {
  // Like the lists that are there, so that other lines stay the same.
  const flowCollectionPadding = !/\[[^\s\]]/.test(source ?? "");
  const text = document.toString({ lineWidth: 0, flowCollectionPadding });
  parseConfig(text);
  return source?.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
}
