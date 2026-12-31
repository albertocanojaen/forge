import { DESIGN_FILES, type DesignKit, parseKit } from "../core/design-kit.js";
import type { Api } from "./api.js";
import { type Base, readTexts } from "./repo-files.js";
import { readWorkBase } from "./setup.js";

export type DesignState = {
  /** The commit that a new run would start from. */
  base: Base;
  /** Without it, the repo has no design. */
  kit?: DesignKit;
  /** What a person wrote about the look, exactly as it is. */
  rules?: string;
};

/** The design that the agents of a repo follow. */
export async function readDesign(api: Api, repo: string): Promise<DesignState> {
  const base = await readWorkBase(api, repo);
  const paths = [DESIGN_FILES.tokens, DESIGN_FILES.rules];
  const [css, rules] = await readTexts(api, repo, base.sha, paths);
  return {
    base,
    ...(css !== undefined && { kit: parseKit(css) }),
    ...(rules !== undefined && { rules }),
  };
}
