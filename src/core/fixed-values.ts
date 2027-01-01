import { z } from "zod";
import { type DesignKit, KIT_FONT } from "./design-kit.js";

const MAX = { found: 20, file: 300, value: 100 };
export const fixedValues = z
  .array(z.strictObject({ file: z.string().max(MAX.file), value: z.string().max(MAX.value) }))
  .max(MAX.found);
export type FixedValue = z.infer<typeof fixedValues>[number];

const SCREEN_FILE = /\.(?:tsx|jsx|vue|svelte|astro|html|css|scss|less)$/i;
/** Tests can have any value, and the files of the design have all of them. */
const OTHER = /[._-](?:test|spec|stories)\.[^/]+$|(?:^|\/)(?:__tests__|tests?|e2e)\/|^design\//i;
/**
 * A color stands after one of these. So "#123" in a text stays the number of an issue, and
 * `href="#add"` a link.
 */
const COLOR =
  /(?<!href=|id=)(?:["'`([,]|:\s{0,9}|\b(?:solid|dashed|dotted|\d(?:px|rem|em|%))\s)(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|(?:rgba?|hsla?|oklch|oklab|lab|lch)\([\d\s.,%/+-]{3,60}\))/gi;
const FONT =
  /\bfont-family\s{0,9}:\s{0,9}([^;{}<\n]{1,100})|\bfontFamily\s{0,9}[:=]\s{0,9}(?:"([^"\n]{1,100})"|'([^'\n]{1,100})')/g;

/** Colors and fonts that a change writes into a screen, and that the design of the app does not have. */
export function fixedValuesIn(patch: string, kit: DesignKit): FixedValue[] {
  const known = new Set(
    [...Object.values(kit.colors).flatMap((color) => Object.values(color)), ...fontsOf(kit)].map(
      same,
    ),
  );
  const found = new Map<string, FixedValue>();
  // A line that a change adds starts with "+", so none of them can look like a new file.
  for (const part of patch.split(/^(?=diff --git )/m)) {
    const start = part.search(/^@@ /m);
    const [, file = ""] = /^\+\+\+ "?b\/(.+?)"?$/m.exec(part.slice(0, Math.max(start, 0))) ?? [];
    if (!SCREEN_FILE.test(file) || OTHER.test(file) || file.length > MAX.file) continue;
    for (const line of part.slice(start).split("\n")) {
      if (!line.startsWith("+")) continue;
      const colors = [...line.matchAll(COLOR)].flatMap(([, color = ""]) => color);
      const fonts = [...line.matchAll(FONT)].flatMap(([, css, double, single]) => {
        const font = (css ?? double ?? single ?? "").trim();
        return KIT_FONT.test(font) && !/^(?:inherit|initial|unset)$/i.test(font) ? font : [];
      });
      for (const value of [...colors, ...fonts]) {
        if (known.has(same(value))) continue;
        found.set(`${file}\n${same(value)}`, { file, value });
        if (found.size === MAX.found) return [...found.values()];
      }
    }
  }
  return [...found.values()];
}

const fontsOf = ({ values }: DesignKit) =>
  Object.entries(values).flatMap(([name, value]) => (name.startsWith("font-") ? value : []));

/** "#FFF" and "#ffffff" are one color, and so is a font with other quotes. */
const same = (value: string) =>
  value
    .toLowerCase()
    .replace(/["'\s]/g, "")
    .replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");
