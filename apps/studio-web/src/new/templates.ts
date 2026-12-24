import type { ProjectStart } from "../../../../src/core/plan.js";
import { call, refresh, useLoad } from "../api.js";

export type Template = {
  id: string;
  name: string;
  description: string;
  commands: string[];
  parts: { id: string; description: string; needs: string[] }[];
  /** The template that this one extends. */
  parent?: string;
  /** Only an own one has it. */
  sha?: string;
  problem?: string;
};

export const useTemplates = () => useLoad<{ templates: Template[] }>("new/templates", () => 60);

/** The name that the server has for a project without a repo. */
export const DRAFT = "-/new";

/** Keeps what a draft starts from. `null` lets the agent recommend something. */
export async function saveStart(plan: number, start: ProjectStart | null) {
  await call(`plans/${DRAFT}/${plan}`, "POST", { start });
  await Promise.all([refresh(`plans/${DRAFT}`), refresh(`new-prompt?plan=${plan}`)]);
}

/** All parts that these need. */
export function neededBy(chosen: string[], parts: Template["parts"]): Set<string> {
  const needed = new Set<string>();
  const look = (id: string) => {
    for (const need of parts.find((one) => one.id === id)?.needs ?? []) {
      if (needed.has(need)) continue;
      needed.add(need);
      look(need);
    }
  };
  chosen.forEach(look);
  return needed;
}
