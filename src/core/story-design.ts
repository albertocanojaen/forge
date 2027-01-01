import { DESIGN_FILES, parseKit } from "./design-kit.js";
import type { ReadFile } from "./harness.js";
import type { WorkItem } from "./work-item.js";

export type StoryDesign = {
  /** By their names in the file, such as "--color-main". */
  values: Record<string, string>;
  rules?: string;
  /** The rules are longer, and this is only their start. */
  cut?: true;
};

/** About 1,250 tokens. With the values it is about 1,700, in every turn of the agent. */
export const MAX_DESIGN_RULES = 5_000;
/**
 * The words that a person uses for a screen, in English and Spanish. In 54 finished pull requests of
 * Forge they found 24 of the 28 that changed a page. The files of the brief found 11 of them.
 */
const SCREEN =
  /(?<!\p{L})(?:pages?|screens?|buttons?|tabs?|dialogs?|menus?|sidebars?|clicks?|layouts?|p[áa]ginas?|pantallas?|bot[óo]n(?:es)?|pesta[ñn]as?|men[úu]s?|clics?)(?!\p{L})/iu;

/** The design of the app, for a story with a screen in a repo that has one. */
export function designFor(
  { title, story, criteria }: Pick<WorkItem, "title" | "story" | "criteria">,
  /** From the base commit, because an agent can change these files. */
  readFile: ReadFile,
): StoryDesign | undefined {
  const text = [title, story, ...criteria.map((one) => one.text)].join("\n");
  if (!SCREEN.test(text.normalize("NFC"))) return undefined;
  const css = readFile(DESIGN_FILES.tokens);
  if (css === undefined) return undefined;
  const { colors, values } = parseKit(css);
  const all = [
    ...Object.entries(colors).map(([name, { light, dark }]) => [
      `--color-${name}`,
      `light-dark(${light}, ${dark})`,
    ]),
    ...Object.entries(values).map(([name, value]) => [`--${name}`, value]),
  ];
  const rules = readFile(DESIGN_FILES.rules)?.trim();
  if (all.length === 0 && !rules) return undefined;
  const design: StoryDesign = { values: Object.fromEntries(all) };
  if (!rules) return design;
  if (rules.length <= MAX_DESIGN_RULES) return { ...design, rules };
  // A rule without its end could say something else.
  const end = rules.lastIndexOf("\n", MAX_DESIGN_RULES);
  return { ...design, rules: rules.slice(0, Math.max(end, 0)), cut: true };
}
