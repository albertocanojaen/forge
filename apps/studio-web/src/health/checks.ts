import type { Check } from "../../../../src/github/checks.js";
import { useLoad } from "../api.js";

export const useChecks = (repo: string, enabled = true) =>
  useLoad<{ checks: Check[] }>(`repos/${repo}/checks`, undefined, enabled);

/** The repo has bundles of the harness, and there are newer ones. */
export const hasHarnessUpdate = (checks: Check[]) => checks.some(({ area }) => area === "Harness");

/** Without its workflow, Forge has never worked in this repo. */
export const isSetUp = (checks: Check[]) =>
  !checks.some(({ area, state }) => area === "Workflow" && state === "missing");
