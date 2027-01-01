import { createHash } from "node:crypto";
import { DESIGN_FILES, type DesignKit, editKit, parseKit } from "../core/design-kit.js";
import { ExplainedError } from "../core/failure.js";
import type { Api } from "./api.js";
import { type Base, openPull, readText, readTexts } from "./repo-files.js";
import { readWorkBase } from "./setup.js";

export type DesignState = {
  /** The commit that a new run would start from. */
  base: Base;
  /** Without it, the repo has no design. */
  kit?: DesignKit & { digest: string };
  /** What a person wrote about the look, exactly as it is. */
  rules?: string;
};

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** The design that the agents of a repo follow. */
export async function readDesign(api: Api, repo: string): Promise<DesignState> {
  const base = await readWorkBase(api, repo);
  const paths = [DESIGN_FILES.tokens, DESIGN_FILES.rules];
  const [css, rules] = await readTexts(api, repo, base.sha, paths);
  return {
    base,
    ...(css !== undefined && { kit: { ...parseKit(css), digest: digestOf(css) } }),
    ...(rules !== undefined && { rules }),
  };
}

/** The new values by their name without `--`, and the file that the person saw. */
export type DesignWish = { digest: string; changes: Record<string, string> };

/** Opens a PR with the new values, when the file is still the one that the person saw. */
export async function openDesign(api: Api, repo: string, { digest, changes }: DesignWish) {
  const base = await readWorkBase(api, repo);
  const path = DESIGN_FILES.tokens;
  const css = await readText(api, repo, base.sha, path);
  if (css === undefined || digestOf(css) !== digest) {
    throw new ExplainedError(
      `\`${path}\` changed on GitHub after you opened it, so nothing is saved. Write down your values, discard them here, and change the new file.`,
    );
  }
  const content = editKit(css, changes);
  if (content === css) throw new ExplainedError("The file has these values already.");
  const list = Object.entries(changes).map(([name, value]) => `- \`--${name}\`: ${value}`);
  return openPull(api, repo, {
    base,
    files: [{ path, content }],
    name: "design",
    title: "Change the design",
    body: `Made with the local page of Forge. The new values:\n\n${list.join("\n")}`,
  });
}
